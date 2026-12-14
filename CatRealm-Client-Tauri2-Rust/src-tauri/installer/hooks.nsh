; Included by installer.nsi (Tauri passes this file's absolute path as
; `installer_hooks`), so ${__FILEDIR__} locates the installer artwork and the
; shared CatRealm installer UI regardless of where Tauri renders the script.
!define CATREALM_INSTALLER_DIR "${__FILEDIR__}"
!define CATREALM_SHARED_INSTALLER_UI "${__FILEDIR__}\..\..\..\CatRealm-Client\build\installer\catrealm-installer-ui.nsh"
