; The standard maintenance page is skipped by /S, so its $R0 comparison is
; unavailable to Tauri's EarlyChecks section. Independently compare registry
; versions immediately before installing any application files.
!macro NSIS_HOOK_PREINSTALL
  Push $R0
  Push $R1
  ReadRegStr $R0 SHCTX "${UNINSTKEY}" "DisplayVersion"
  ${If} $R0 != ""
    nsis_tauri_utils::SemverCompare "${VERSION}" "$R0"
    Pop $R1
    ${If} $R1 == -1
      DetailPrint "A newer version is installed. In-place downgrade is disabled."
      Pop $R1
      Pop $R0
      SetErrorLevel 2
      Abort "A newer version is installed. In-place downgrade is disabled."
    ${EndIf}
  ${EndIf}
  Pop $R1
  Pop $R0
!macroend
