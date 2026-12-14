; Sparky (electron-builder) hooks for the dark CatRealm installer pages.
; Wired in through `build.nsis.include` in package.json. electron-builder also
; compiles the uninstaller from the same script (BUILD_UNINSTALLER) and treats
; warnings as errors, so UI code stays installer-only.

!define SPARKY_RUN_VALUE "${APP_ID}"
!define SPARKY_RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define SPARKY_STARTUP_APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"

!ifndef BUILD_UNINSTALLER

; Render crisply at 125%/150%/... instead of being bitmap-stretched by Windows.
; (electron-builder's NSIS 3.04 has no ManifestDPIAwareness, so this is
; system-DPI aware, which is what the page scaling uses.)
ManifestDPIAware true

!define CRUI_ASSETS "${__FILEDIR__}\sparky"
!define CRUI_FOLDER_NAME "${APP_FILENAME}"
!define CRUI_VERSION_TEXT "VERSION ${VERSION}"
!define CRUI_APP_VERSION "${VERSION}"
!define CRUI_WELCOME_PRE SparkyWelcomePre
!define CRUI_READY_PRE SparkyReadyPre
!define CRUI_LAUNCH_FUNC SparkyLaunch
!define CRUI_ACCENT_CR 0xFF5C7C
!define CRUI_BADGE_TEXT 0xB9A6FF
!define CRUI_BADGE_BG 0x211A3A
; Electron's app.setLoginItemSettings() names the Run value after the AppUserModelId,
; which main.cjs sets to the appId (app.catrealm.client).
!include "${__FILEDIR__}\catrealm-installer-ui.nsh"

; Functions live in customHeader because they use variables that
; electron-builder declares after this file is included.
!macro customHeader
  ShowInstDetails show
  AutoCloseWindow true

  ; electron-builder's install section turns details off before it extracts
  ; the app, so this hidden section runs first and fills the Installing log.
  Section "-CatRealmInstallLog"
    ${IfNot} ${Silent}
      SetDetailsPrint both
      DetailPrint "Output folder: $INSTDIR"
      DetailPrint "Extract: ${APP_EXECUTABLE_FILENAME} and app resources"
    ${EndIf}
  SectionEnd

  Function SparkyWelcomePre
    ; electron-updater runs the installer with --updated: skip to the Updating page
    ${if} ${isUpdated}
      StrCpy $CRUI_UpdateMode 1
      ReadRegStr $CRUI_OldVersion HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
      Abort
    ${endif}
    ; Reflect the current sign-in setting when Sparky is already installed:
    ; off when there is no Run entry, or it is turned off in Startup Apps
    ReadRegStr $R0 HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
    ${if} $R0 != ""
      ReadRegStr $R0 HKCU "${SPARKY_RUN_KEY}" "${SPARKY_RUN_VALUE}"
      ${if} $R0 == ""
        StrCpy $CRUI_StartAtLogin 0
      ${else}
        !insertmacro CRUI_IS_STARTUP_DISABLED "${SPARKY_RUN_VALUE}"
        ${if} $R1 = 1
          StrCpy $CRUI_StartAtLogin 0
        ${endif}
      ${endif}
    ${endif}
  FunctionEnd

  Function SparkyReadyPre
    ; After an update, relaunch the app as the one-click installer used to
    ${if} ${isUpdated}
      Call SparkyLaunch
      Abort
    ${endif}
  FunctionEnd

  Function SparkyLaunch
    HideWindow
    ${if} ${isUpdated}
      StrCpy $R0 "--updated"
    ${else}
      StrCpy $R0 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$R0"
  FunctionEnd
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The Welcome page goes after the (skipped) install-mode page, which resets
; $INSTDIR, so the folder picked on Welcome is the one that gets used.
!macro customPageAfterChangeDir
  !insertmacro CRUI_PAGE_WELCOME
  !insertmacro CRUI_INSTFILES_SHOW
!macroend

!macro customFinishPage
  !insertmacro CRUI_PAGE_READY
!macroend

!macro customInstall
  ${IfNot} ${Silent}
    SetDetailsPrint both
    DetailPrint "Create shortcut: $newStartMenuLink"
  ${EndIf}
  ${if} $CRUI_WelcomeShown == "1"
    ${if} $CRUI_DesktopShortcut == "0"
      Delete "$newDesktopLink"
      System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
    ${else}
      DetailPrint "Create shortcut: $newDesktopLink"
    ${endif}
    ${if} $CRUI_StartAtLogin == "1"
      DetailPrint "Start ${PRODUCT_NAME} at sign-in"
      ; Keep a Windows Startup Apps disable choice on reinstall. A new Run
      ; entry is enabled by default, including when the user checks this box
      ; after a previous install left it absent.
      ReadRegStr $R0 HKCU "${SPARKY_RUN_KEY}" "${SPARKY_RUN_VALUE}"
      WriteRegStr HKCU "${SPARKY_RUN_KEY}" "${SPARKY_RUN_VALUE}" "$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\""
      ${if} $R0 == ""
        DeleteRegValue HKCU "${SPARKY_STARTUP_APPROVED_KEY}" "${SPARKY_RUN_VALUE}"
      ${endif}
    ${else}
      DeleteRegValue HKCU "${SPARKY_RUN_KEY}" "${SPARKY_RUN_VALUE}"
    ${endif}
  ${endif}
!macroend

!else

; Electron Builder also calls the old uninstaller during an update. Keep the
; login preference then, but remove it when Sparky is actually uninstalled.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    DeleteRegValue HKCU "${SPARKY_RUN_KEY}" "${SPARKY_RUN_VALUE}"
    DeleteRegValue HKCU "${SPARKY_STARTUP_APPROVED_KEY}" "${SPARKY_RUN_VALUE}"
  ${EndIf}
!macroend

!endif
