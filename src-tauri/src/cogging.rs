use crate::device::write_verified;
use crate::protocol::*;
use crate::transport::Session;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

fn available(s: &Session, t: u64) -> Result<(), String> {
    s.check(t)?;
    if s.cogging_restart_required.load(Ordering::SeqCst) {
        return Err("Cogging completion is unconfirmed. Restart the board and reconnect.".into());
    }
    if s.read(13, t)? != vec![0.] {
        return Err("Cogging requires Sensored FOC mode".into());
    }
    Ok(())
}

fn disable(s: &Session, t: u64) -> Result<(), String> {
    s.write(102, &[0.], t)?;
    s.enabled.store(false, Ordering::SeqCst);
    s.cogging_test_active.store(false, Ordering::SeqCst);
    Ok(())
}

pub fn set_test(s: &Session, enabled: bool, t: u64) -> Result<MotorConfig, String> {
    if !enabled {
        disable(s, t)?;
        s.write(104, &[0.], t)?;
        return s.read_config(t);
    }
    available(s, t)?;
    if !s.cogging_ready.load(Ordering::SeqCst) {
        return Err(
            "A confirmed cogging recording in this session is required before testing".into(),
        );
    }
    let result = (|| {
        disable(s, t)?;
        s.write(104, &[0.], t)?;
        write_verified(s, 14, &[1.], t)?;
        write_verified(s, 54, &[0.], t)?;
        // foc_enable restores last_motor_mode. Cache Torque, not the preceding
        // position/speed mode, before enabling PWM.
        disable(s, t)?;
        s.write(102, &[1.], t)?;
        s.enabled.store(true, Ordering::SeqCst);
        if s.read(14, t)? != vec![1.] || s.read(54, t)? != vec![0.] {
            return Err(
                "Manual test requires verified Torque mode and zero reference current".into(),
            );
        }
        let config = s.read_config(t)?;
        s.check(t)?;
        s.cogging_test_active.store(true, Ordering::SeqCst);
        s.check(t)?;
        Ok(config)
    })();
    if result.is_err() {
        // Cleanup can only disable output; never resume a previous motion.
        let cleanup = disable(s, s.token());
        if let Err(e) = cleanup {
            return Err(format!(
                "{}; output disable unconfirmed: {e}",
                result.unwrap_err()
            ));
        }
    }
    result
}

pub fn record(s: &Session, t: u64) -> Result<CommissionResult, String> {
    record_with_limits(s, t, 300, Duration::from_secs(10))
}

fn record_with_limits(
    s: &Session,
    t: u64,
    seconds: u64,
    capture_timeout: Duration,
) -> Result<CommissionResult, String> {
    available(s, t)?;
    if s.cogging_test_active.load(Ordering::SeqCst) {
        return Err("End the manual cogging test before recording again".into());
    }
    if !s.enabled.load(Ordering::SeqCst) {
        return Err("Enable motor output explicitly before commissioning".into());
    }
    let old = s.subscriptions.lock().clone();
    s.cogging_ready.store(false, Ordering::SeqCst);
    s.observed
        .lock()
        .cogging
        .remove(&s.node.load(Ordering::SeqCst));
    s.observed
        .lock()
        .cogging_errors
        .remove(&s.node.load(Ordering::SeqCst));
    let result = (|| {
        s.set_streams(vec![], t)?;
        s.cogging.store(true, Ordering::SeqCst);
        let after = s.observed.lock().event_sequence;
        s.write(104, &[0.], t)?;
        // Set before dispatch: a lost ACK can still mean the routine started.
        s.cogging_restart_required.store(true, Ordering::SeqCst);
        s.write(85, &[], t)?;
        s.wait_event(1, after, seconds, t)?;
        s.cogging_restart_required.store(false, Ordering::SeqCst);
        // Acquisition continues independently after motor output is disabled.
        disable(s, t)?;
        let end = Instant::now() + capture_timeout;
        loop {
            s.check(t)?;
            if let Some(error) = s
                .observed
                .lock()
                .cogging_errors
                .get(&s.node.load(Ordering::SeqCst))
                .cloned()
            {
                return Err(error);
            }
            let lut = s
                .observed
                .lock()
                .cogging
                .get(&s.node.load(Ordering::SeqCst))
                .cloned()
                .unwrap_or_default();
            if lut.iter().any(|v| !v.is_finite()) {
                return Err("Cogging capture contains non-finite current values".into());
            }
            if lut.len() == 1024 {
                return Ok(CommissionResult {
                    config: s.read_config(t)?,
                    cogging_lut: lut,
                    cogging_recording_confirmed: true,
                    cogging_capture_warning: None,
                });
            }
            if Instant::now() >= end {
                // Firmware 0.3.0 stops plotter_line inside get_cogging_current
                // before its send loop flushes the last sample. The completion
                // event above confirms the on-drive recording independently of
                // the PC's diagnostic copy. Preserve all received values as-is.
                if lut.len() == 1023 {
                    return Ok(CommissionResult {
                        config: s.read_config(t)?,
                        cogging_lut: lut,
                        cogging_recording_confirmed: true,
                        cogging_capture_warning: Some("Firmware reported recording complete, but the PC received only 1023/1024 samples. Manual testing uses the on-drive table. The missing sample has not been reconstructed; partial CSV/graph use received order, not mechanical position.".into()),
                    });
                }
                return Err(format!(
                    "Cogging capture incomplete: {}/1024 samples",
                    lut.len()
                ));
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    })();
    // Retain the operation lock while restoring subscriptions, including after
    // E-STOP (whose generation invalidated the original token).
    let cleanup_token = s.token();
    let stopped = disable(s, cleanup_token);
    s.cogging.store(false, Ordering::SeqCst);
    let restored = s
        .clear_remote_streams(cleanup_token)
        .and_then(|_| s.set_streams(old, cleanup_token));
    let mut errors = vec![];
    if let Err(e) = &result {
        errors.push(e.clone());
    }
    if let Err(e) = stopped {
        errors.push(format!("Output disable unconfirmed: {e}"));
    }
    if let Err(e) = restored {
        errors.push(format!("Telemetry restoration failed: {e}"));
    }
    if !errors.is_empty() {
        if s.cogging_restart_required.load(Ordering::SeqCst) {
            errors
                .push("Restart the board and reconnect; commissioning has no abort command".into());
        }
        return Err(errors.join("; "));
    }
    s.check(t)?;
    s.cogging_ready.store(true, Ordering::SeqCst);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::simulator::DeviceSimulator;
    use crate::transport::Link;
    use parking_lot::Mutex;
    use std::collections::VecDeque;
    use std::sync::{atomic::AtomicU8, Arc};

    struct TestLink {
        sim: DeviceSimulator,
        decoder: Decoder,
        replies: VecDeque<Vec<u8>>,
        fault: Arc<AtomicU8>,
        sent: Arc<Mutex<Vec<Frame>>>,
        recording: bool,
        cogging_stream_count: usize,
    }
    impl Link for TestLink {
        fn send(&mut self, bytes: &[u8]) -> Result<(), String> {
            let frame = Decoder::default().feed(bytes).remove(0);
            let fault = self.fault.load(Ordering::SeqCst);
            self.sent.lock().push(frame.clone());
            if frame.kind == WRITE && frame.address == 85 {
                self.recording = true;
                self.cogging_stream_count = 0;
            }
            let reject = (fault == 5 && frame.kind == WRITE && frame.address == 91)
                || (fault == 7 && self.recording && frame.kind == ENABLE_STREAM)
                || (fault == 8 && frame.kind == DISABLE_STREAM && frame.address == 79);
            if fault == 8 && reject {
                self.fault.store(0, Ordering::SeqCst);
            }
            if reject
                || (fault == 4 && frame.kind == READ && frame.address == 54)
                || (fault == 6 && frame.kind == READ && frame.address == 91)
            {
                self.replies.push_back(
                    Frame {
                        kind: RESPONSE,
                        node: frame.node,
                        address: frame.address,
                        data: if reject {
                            vec![255]
                        } else if fault == 4 {
                            2f32.to_le_bytes().to_vec()
                        } else {
                            vec![0]
                        },
                    }
                    .bytes(),
                );
                return Ok(());
            }
            self.sim.send(bytes)
        }
        fn receive(&mut self) -> Result<Vec<u8>, String> {
            if let Some(reply) = self.replies.pop_front() {
                return Ok(reply);
            }
            let bytes = self.sim.receive()?;
            let fault = self.fault.load(Ordering::SeqCst);
            let mut out = vec![];
            for mut frame in self.decoder.feed(&bytes) {
                if [3, 11].contains(&fault) && frame.kind == EVENT && frame.address == 1 {
                    continue;
                }
                if frame.kind == STREAM && frame.address == 92 {
                    self.cogging_stream_count += 1;
                    if ([9, 11].contains(&fault) && self.cogging_stream_count == 1024)
                        || (fault == 10 && [1, 1024].contains(&self.cogging_stream_count))
                    {
                        continue;
                    }
                    if fault == 1 {
                        continue;
                    }
                    if fault == 2 {
                        frame.data = f32::NAN.to_le_bytes().to_vec();
                    }
                    if fault == 12 && self.cogging_stream_count == 1024 {
                        frame.data.truncate(3);
                    }
                }
                out.extend(frame.bytes());
            }
            Ok(out)
        }
    }
    type Fixture = (Arc<Session>, Arc<AtomicU8>, Arc<Mutex<Vec<Frame>>>);
    fn fixture(fault: u8) -> Fixture {
        let fault = Arc::new(AtomicU8::new(fault));
        let sent = Arc::new(Mutex::new(vec![]));
        let s = Session::start(
            Box::new(TestLink {
                sim: DeviceSimulator::with_complete_cogging_transfer(0),
                decoder: Decoder::default(),
                replies: VecDeque::new(),
                fault: fault.clone(),
                sent: sent.clone(),
                recording: false,
                cogging_stream_count: 0,
            }),
            0,
            true,
            Duration::from_secs(2),
        );
        s.write(102, &[1.], s.token()).unwrap();
        s.enabled.store(true, Ordering::SeqCst);
        s.set_streams(vec![72, 79], s.token()).unwrap();
        (s, fault, sent)
    }
    #[test]
    fn record_disables_compensation_and_output_and_manual_test_neutralizes_old_motion() {
        let (s, _, sent) = fixture(0);
        s.write(91, &[1.], s.token()).unwrap();
        let result = record(&s, s.token()).unwrap();
        assert_eq!(result.cogging_lut.len(), 1024);
        assert!(result.cogging_recording_confirmed);
        assert!(result.cogging_capture_warning.is_none());
        assert_eq!(result.config["anti_cogging_enable"], 0.);
        assert_eq!(result.config["motor_mode"], 0.);
        assert!(!s.enabled.load(Ordering::SeqCst));
        // A previous nonzero current and position mode must not reappear at enable.
        s.write(14, &[1.], s.token()).unwrap();
        s.write(54, &[3.], s.token()).unwrap();
        s.write(14, &[3.], s.token()).unwrap();
        sent.lock().clear();
        let config = set_test(&s, true, s.token()).unwrap();
        assert_eq!(config["motor_mode"], 1.);
        assert_eq!(s.read(54, s.token()).unwrap(), vec![0.]);
        let writes: Vec<_> = sent
            .lock()
            .iter()
            .filter(|f| f.kind == WRITE)
            .map(|f| (f.address, f.data.clone()))
            .collect();
        assert_eq!(
            writes,
            vec![
                (102, vec![0]),
                (104, vec![0]),
                (14, vec![1]),
                (54, 0f32.to_le_bytes().to_vec()),
                (102, vec![0]),
                (102, vec![1])
            ]
        );
        assert!(s
            .write(55, &[100.], s.token())
            .unwrap_err()
            .contains("End the manual"));
        write_verified(&s, 91, &[1.], s.token()).unwrap();
        assert_eq!(set_test(&s, false, s.token()).unwrap()["motor_mode"], 0.);
        s.write(8, &[], s.token()).unwrap();
        s.write(91, &[0.], s.token()).unwrap();
        s.write(6, &[], s.token()).unwrap();
        assert_eq!(s.read(91, s.token()).unwrap(), vec![1.]);
        s.write(15, &[8.], s.token()).unwrap();
        assert!(!s.cogging_ready.load(Ordering::SeqCst));
        assert!(set_test(&s, true, s.token()).is_err());
        s.close();
    }
    #[test]
    fn sensored_and_current_session_capture_are_required() {
        let (s, _, sent) = fixture(0);
        assert!(set_test(&s, true, s.token())
            .unwrap_err()
            .contains("confirmed cogging"));
        s.write(13, &[1.], s.token()).unwrap();
        sent.lock().clear();
        assert!(record(&s, s.token()).unwrap_err().contains("Sensored"));
        assert!(!sent
            .lock()
            .iter()
            .any(|f| f.kind == WRITE && f.address == 85));
        assert!(set_test(&s, true, s.token())
            .unwrap_err()
            .contains("Sensored"));
        s.close();
    }
    #[test]
    fn incomplete_or_nonfinite_capture_does_not_unlock_testing() {
        for fault in [1, 2] {
            let (s, _, _) = fixture(fault);
            let error =
                record_with_limits(&s, s.token(), 2, Duration::from_millis(50)).unwrap_err();
            assert!(
                error.contains(if fault == 1 {
                    "incomplete"
                } else {
                    "non-finite"
                }),
                "{error}"
            );
            assert!(!s.cogging_ready.load(Ordering::SeqCst));
            assert!(!s.enabled.load(Ordering::SeqCst));
            assert!(!s.cogging_restart_required.load(Ordering::SeqCst));
            assert_eq!(*s.subscriptions.lock(), vec![72, 79]);
            assert!(set_test(&s, true, s.token()).is_err());
            s.close();
        }
    }
    #[test]
    fn missing_completion_event_requires_restart_and_blocks_bypass() {
        let (s, _, _) = fixture(3);
        let error = record_with_limits(&s, s.token(), 0, Duration::from_millis(50)).unwrap_err();
        assert!(error.contains("Restart the board"));
        assert!(s.diagnostics().cogging_restart_required);
        assert_eq!(*s.subscriptions.lock(), vec![72, 79]);
        assert!(record(&s, s.token()).is_err());
        assert!(s.write(102, &[1.], s.token()).is_err());
        assert!(s.write(8, &[], s.token()).is_err());
        assert!(crate::device::change_node(&s, 7, s.token()).is_err());
        s.close();
    }
    #[test]
    fn estop_during_recording_disables_output_and_restores_streams() {
        let (s, _, _) = fixture(3);
        let task = s.clone();
        let t = s.token();
        let worker = std::thread::spawn(move || record(&task, t));
        let deadline = Instant::now() + Duration::from_secs(2);
        while !s.cogging_restart_required.load(Ordering::SeqCst) {
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(2));
        }
        s.emergency_stop().unwrap();
        assert!(worker.join().unwrap().unwrap_err().contains("cancelled"));
        assert!(s.diagnostics().cogging_restart_required);
        assert!(!s.enabled.load(Ordering::SeqCst));
        assert_eq!(*s.subscriptions.lock(), vec![72, 79]);
        s.close();
    }
    #[test]
    fn wrong_zero_current_readback_never_leaves_output_enabled() {
        let (s, fault, _) = fixture(0);
        record(&s, s.token()).unwrap();
        fault.store(4, Ordering::SeqCst);
        assert!(set_test(&s, true, s.token())
            .unwrap_err()
            .contains("readback"));
        assert!(!s.enabled.load(Ordering::SeqCst));
        assert!(!s.cogging_test_active.load(Ordering::SeqCst));
        s.close();
    }
    #[test]
    fn compensation_negative_ack_and_wrong_readback_are_errors() {
        let (s, fault, _) = fixture(0);
        record(&s, s.token()).unwrap();
        set_test(&s, true, s.token()).unwrap();
        fault.store(5, Ordering::SeqCst);
        assert!(write_verified(&s, 91, &[1.], s.token())
            .unwrap_err()
            .contains("status -1"));
        fault.store(6, Ordering::SeqCst);
        assert!(write_verified(&s, 91, &[1.], s.token())
            .unwrap_err()
            .contains("readback"));
        s.emergency_stop().unwrap();
        assert!(!s.cogging_test_active.load(Ordering::SeqCst));
        s.close();
    }
    #[test]
    fn telemetry_restoration_failure_is_not_reported_as_success() {
        let (s, _, _) = fixture(7);
        let error = record(&s, s.token()).unwrap_err();
        assert!(error.contains("Telemetry restoration failed"));
        assert!(!s.cogging_ready.load(Ordering::SeqCst));
        assert!(!s.enabled.load(Ordering::SeqCst));
        s.close();
    }
    #[test]
    fn partial_stream_preparation_failure_restores_original_subscriptions() {
        let (s, _, sent) = fixture(8);
        let error = record(&s, s.token()).unwrap_err();
        assert!(error.contains("status -1"));
        assert_eq!(*s.subscriptions.lock(), vec![72, 79]);
        assert!(!s.enabled.load(Ordering::SeqCst));
        assert!(!sent
            .lock()
            .iter()
            .any(|f| f.kind == WRITE && f.address == 85));
        s.close();
    }
    #[test]
    fn confirmed_recording_with_1023_samples_can_test_without_fabricating_a_sample() {
        let (s, _, _) = fixture(9);
        let result = record_with_limits(&s, s.token(), 2, Duration::from_secs(3)).unwrap();
        assert!(result.cogging_recording_confirmed);
        assert_eq!(result.cogging_lut.len(), 1023);
        assert!(result
            .cogging_capture_warning
            .unwrap()
            .contains("1023/1024"));
        assert!(!s.enabled.load(Ordering::SeqCst));
        assert_eq!(*s.subscriptions.lock(), vec![72, 79]);
        assert!(s.cogging_ready.load(Ordering::SeqCst));
        set_test(&s, true, s.token()).unwrap();
        write_verified(&s, 91, &[1.], s.token()).unwrap();
        set_test(&s, false, s.token()).unwrap();
        s.write(8, &[], s.token()).unwrap();
        s.close();
    }
    #[test]
    fn an_unrecognized_short_transfer_still_blocks_testing() {
        let (s, _, _) = fixture(10);
        let error = record_with_limits(&s, s.token(), 2, Duration::from_secs(3)).unwrap_err();
        assert!(error.contains("1022/1024"), "{error}");
        assert!(!s.cogging_ready.load(Ordering::SeqCst));
        assert!(set_test(&s, true, s.token()).is_err());
        s.close();
    }
    #[test]
    fn short_transfer_without_completion_event_cannot_unlock_testing() {
        let (s, _, _) = fixture(11);
        assert!(record_with_limits(&s, s.token(), 2, Duration::from_secs(3)).is_err());
        assert_eq!(s.observed.lock().cogging.get(&0).unwrap().len(), 1023);
        assert!(!s.cogging_ready.load(Ordering::SeqCst));
        assert!(set_test(&s, true, s.token()).is_err());
        assert!(s.diagnostics().cogging_restart_required);
        s.close();
    }
    #[test]
    fn malformed_last_sample_does_not_masquerade_as_the_known_firmware_omission() {
        let (s, _, _) = fixture(12);
        let error = record_with_limits(&s, s.token(), 2, Duration::from_secs(3)).unwrap_err();
        assert!(error.contains("malformed"), "{error}");
        assert!(!s.cogging_ready.load(Ordering::SeqCst));
        assert!(set_test(&s, true, s.token()).is_err());
        s.close();
    }
}
