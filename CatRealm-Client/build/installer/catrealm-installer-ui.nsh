; CatRealm dark installer UI, shared by Sparky (electron-builder) and Sushi (Tauri).
;
; Each page is one full-window background bitmap (rendered by
; CatRealm-Client/tools/render-installer-art.py) with a few live controls on top:
; the version text, the install path box, the checkboxes, and on the Installing
; page NSIS's own status text, progress bar and log. Buttons, links and checkbox
; labels are part of the bitmap; clicks on the bitmap are hit-tested here.
;
; Layout numbers below are at 100% scale and must match the render script.
;
; Before including, define:
;   CRUI_ASSETS          folder holding ui\{welcome,installing,updating,ready,check-on,check-off}-<scale>.bmp
;   CRUI_FOLDER_NAME     folder appended when the user browses to a parent folder
;   CRUI_VERSION_TEXT    text for the version badge on the Welcome page
;   CRUI_APP_VERSION     version being installed, for the Updating page badge
;   CRUI_WELCOME_PRE     function run before the Welcome page (Abort in it skips the page)
;   CRUI_READY_PRE       function run before the Ready page (Abort in it skips the page)
;   CRUI_LAUNCH_FUNC     function that starts the app when "Launch now" is ticked
;   CRUI_ACCENT_CR       theme accent as COLORREF (0xBBGGRR), for the progress bar
;   CRUI_BADGE_TEXT      badge text colour (0xRRGGBB)
;   CRUI_BADGE_BG        badge fill colour (0xRRGGBB), flat, as rendered
; Then insert CRUI_PAGE_WELCOME, CRUI_INSTFILES_SHOW (right before MUI_PAGE_INSTFILES)
; and CRUI_PAGE_READY in page order. Read $CRUI_WelcomeShown, $CRUI_DesktopShortcut
; and $CRUI_StartAtLogin in the install section.
;
; For an update (the app updating itself), set $CRUI_UpdateMode to 1 and
; $CRUI_OldVersion to the installed version in CRUI_WELCOME_PRE before
; skipping the page: the Installing page then shows the Updating art instead,
; with no buttons and an "old -> new" version badge.

!ifndef CRUI_INCLUDED
!define CRUI_INCLUDED

!include LogicLib.nsh
!include nsDialogs.nsh
!include WinMessages.nsh

; Colours: NSIS SetCtlColors takes 0xRRGGBB, Win32 messages take COLORREF 0xBBGGRR.
!define CRUI_BG            0x15111F
!define CRUI_TEXT          0xF2F3F5
!define CRUI_TEXT2         0xB5BAC1
!define CRUI_FIELD         0x120E1C
!define CRUI_LOG_CR        0x170C0F   ; 0x0F0C17
!define CRUI_LOGTEXT_CR    0xC1BAB5   ; 0xB5BAC1
!define CRUI_TRACK_CR      0x2F2225   ; 0x25222F
!define CRUI_CAPTION_CR    0x28161B   ; 0x1B1628
!define CRUI_CAPTIONTXT_CR 0xF5F3F2

Var CRUI_Scale            ; asset scale in percent: 100, 125, 150, 175 or 200
Var CRUI_Page             ; current custom page dialog
Var CRUI_FontUI
Var CRUI_FontBadge
Var CRUI_FontMono
Var CRUI_BmpWelcome
Var CRUI_BmpInstalling
Var CRUI_BmpUpdating
Var CRUI_BmpReady
Var CRUI_BmpCheckOn
Var CRUI_BmpCheckOff
Var CRUI_PathEdit
Var CRUI_Check1
Var CRUI_Check2
Var CRUI_CheckLaunch
Var CRUI_WelcomeShown     ; 1 once the Welcome page was left with Install
Var CRUI_DesktopShortcut  ; 1/0, from the Welcome page
Var CRUI_StartAtLogin     ; 1/0, from the Welcome page (preset it in CRUI_WELCOME_PRE)
Var CRUI_LaunchApp        ; 1/0, from the Ready page
Var CRUI_UpdateMode       ; 1 when the app is updating itself (set in CRUI_WELCOME_PRE)
Var CRUI_OldVersion       ; installed version before an update, if known

; ── helpers ───────────────────────────────────────────────────────────────

; Scale a 100% pixel value to the current asset scale.
!macro CRUI_PX OUT VALUE
  IntOp ${OUT} ${VALUE} * $CRUI_Scale
  IntOp ${OUT} ${OUT} / 100
!macroend

!macro CRUI_FONT OUT FACE PX WEIGHT
  IntOp $R0 ${PX} * $CRUI_Scale
  IntOp $R0 $R0 / 100
  IntOp $R0 0 - $R0
  System::Call 'gdi32::CreateFontW(i R0, i 0, i 0, i 0, i ${WEIGHT}, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, w "${FACE}") p.s'
  Pop ${OUT}
!macroend

!macro CRUI_LOADBMP OUT NAME
  System::Call 'user32::LoadImageW(p 0, w "$PLUGINSDIR\crui-${NAME}.bmp", i 0, i 0, i 0, i 0x10) p.s'
  Pop ${OUT}
!macroend

!macro CRUI_EXTRACT SCALE
  File "/oname=$PLUGINSDIR\crui-welcome.bmp" "${CRUI_ASSETS}\ui\welcome-${SCALE}.bmp"
  File "/oname=$PLUGINSDIR\crui-installing.bmp" "${CRUI_ASSETS}\ui\installing-${SCALE}.bmp"
  File "/oname=$PLUGINSDIR\crui-updating.bmp" "${CRUI_ASSETS}\ui\updating-${SCALE}.bmp"
  File "/oname=$PLUGINSDIR\crui-ready.bmp" "${CRUI_ASSETS}\ui\ready-${SCALE}.bmp"
  File "/oname=$PLUGINSDIR\crui-check-on.bmp" "${CRUI_ASSETS}\ui\check-on-${SCALE}.bmp"
  File "/oname=$PLUGINSDIR\crui-check-off.bmp" "${CRUI_ASSETS}\ui\check-off-${SCALE}.bmp"
!macroend

; Move a control to a 100%-space rectangle.
!macro CRUI_PLACE HWND X Y W H
  !insertmacro CRUI_PX $R1 ${X}
  !insertmacro CRUI_PX $R2 ${Y}
  !insertmacro CRUI_PX $R3 ${W}
  !insertmacro CRUI_PX $R4 ${H}
  System::Call 'user32::SetWindowPos(p ${HWND}, p 0, i R1, i R2, i R3, i R4, i 0x14)'
!macroend

; Strip borders and client edges from a control.
!macro CRUI_FLATTEN HWND
  System::Call 'user32::GetWindowLongW(p ${HWND}, i -16) i.R1'
  IntOp $R1 $R1 & 0xFF7FFFFF ; ~WS_BORDER
  System::Call 'user32::SetWindowLongW(p ${HWND}, i -16, i R1)'
  System::Call 'user32::GetWindowLongW(p ${HWND}, i -20) i.R1'
  IntOp $R1 $R1 & 0xFFFDFDFF ; ~(WS_EX_CLIENTEDGE | WS_EX_STATICEDGE)
  System::Call 'user32::SetWindowLongW(p ${HWND}, i -20, i R1)'
  System::Call 'user32::SetWindowPos(p ${HWND}, p 0, i 0, i 0, i 0, i 0, i 0x37)'
!macroend

; Full-page background bitmap at the bottom of the z-order. Every nsDialogs
; control has WS_CLIPSIBLINGS, so the bitmap never paints over the live controls.
!macro CRUI_BACKGROUND BMP CLICKFUNC
  ${NSD_CreateBitmap} 0 0 100% 100% ""
  Pop $R5
  ${NSD_AddStyle} $R5 ${SS_NOTIFY}
  SendMessage $R5 ${STM_SETIMAGE} ${IMAGE_BITMAP} ${BMP}
  System::Call 'user32::SetWindowPos(p R5, p 1, i 0, i 0, i 0, i 0, i 0x13)'
  ${NSD_OnClick} $R5 ${CLICKFUNC}
!macroend

!macro CRUI_CHECKBOX OUT X Y STATE CLICKFUNC
  !insertmacro CRUI_PX $R1 ${X}
  !insertmacro CRUI_PX $R2 ${Y}
  !insertmacro CRUI_PX $R3 18
  ${NSD_CreateBitmap} $R1 $R2 $R3 $R3 ""
  Pop ${OUT}
  ${NSD_AddStyle} ${OUT} ${SS_NOTIFY}
  ${If} ${STATE} = 1
    SendMessage ${OUT} ${STM_SETIMAGE} ${IMAGE_BITMAP} $CRUI_BmpCheckOn
  ${Else}
    SendMessage ${OUT} ${STM_SETIMAGE} ${IMAGE_BITMAP} $CRUI_BmpCheckOff
  ${EndIf}
  ${NSD_OnClick} ${OUT} ${CLICKFUNC}
!macroend

!macro CRUI_SETCHECK HWND STATE
  ${If} ${STATE} = 1
    SendMessage ${HWND} ${STM_SETIMAGE} ${IMAGE_BITMAP} $CRUI_BmpCheckOn
  ${Else}
    SendMessage ${HWND} ${STM_SETIMAGE} ${IMAGE_BITMAP} $CRUI_BmpCheckOff
  ${EndIf}
!macroend

; Cursor position in 100% page coordinates -> $R8, $R9.
Function CRUI.CursorPos
  System::Call '*(i 0, i 0) p.R7'
  System::Call 'user32::GetCursorPos(p R7)'
  System::Call 'user32::ScreenToClient(p $CRUI_Page, p R7)'
  System::Call '*$R7(i .R8, i .R9)'
  System::Free $R7
  IntOp $R8 $R8 * 100
  IntOp $R8 $R8 / $CRUI_Scale
  IntOp $R9 $R9 * 100
  IntOp $R9 $R9 / $CRUI_Scale
FunctionEnd

!macro CRUI_IF_HIT X0 Y0 X1 Y1
  ${If} $R8 >= ${X0}
  ${AndIf} $R8 < ${X1}
  ${AndIf} $R9 >= ${Y0}
  ${AndIf} $R9 < ${Y1}
!macroend

; Live controls sitting over the background bitmap can miss their first paint;
; repaint the whole page once right after it is shown.
Function CRUI.Repaint
  ${NSD_KillTimer} CRUI.Repaint
  ; RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW
  System::Call 'user32::RedrawWindow(p $CRUI_Page, p 0, p 0, i 0x185)'
FunctionEnd

Function CRUI.Next
  SendMessage $HWNDPARENT 0x408 1 0 ; WM_NOTIFY_OUTER_NEXT
FunctionEnd

Function CRUI.Cancel
  SendMessage $HWNDPARENT ${WM_COMMAND} 2 0 ; IDCANCEL
FunctionEnd

; ── window setup ──────────────────────────────────────────────────────────

!macro CRUI_HIDE_OUTER ID
  GetDlgItem $3 $HWNDPARENT ${ID}
  ${If} $3 <> 0
    ShowWindow $3 ${SW_HIDE}
    System::Call 'user32::SetWindowPos(p r3, p 0, i -4000, i -4000, i 0, i 0, i 0x15)'
  ${EndIf}
!macroend

!ifndef MUI_CUSTOMFUNCTION_GUIINIT
  !define MUI_CUSTOMFUNCTION_GUIINIT CRUI.GUIInit
!endif

Function CRUI.GUIInit
  ; Pick the asset scale from the window DPI (GetDpiForWindow needs Windows 10 1607).
  StrCpy $0 0
  System::Call 'user32::GetDpiForWindow(p $HWNDPARENT) i.r0'
  ${If} $0 < 96
    System::Call 'user32::GetDC(p 0) p.r1'
    System::Call 'gdi32::GetDeviceCaps(p r1, i 88) i.r0'
    System::Call 'user32::ReleaseDC(p 0, p r1)'
  ${EndIf}
  IntOp $0 $0 * 100
  IntOp $0 $0 / 96
  ${If} $0 >= 200
    StrCpy $CRUI_Scale 200
  ${ElseIf} $0 >= 175
    StrCpy $CRUI_Scale 175
  ${ElseIf} $0 >= 150
    StrCpy $CRUI_Scale 150
  ${ElseIf} $0 >= 125
    StrCpy $CRUI_Scale 125
  ${Else}
    StrCpy $CRUI_Scale 100
  ${EndIf}

  ; Test builds can pin a scale (e.g. makensis -DCRUI_FORCE_SCALE=200) to check
  ; every asset set on one monitor.
  !ifdef CRUI_FORCE_SCALE
    StrCpy $CRUI_Scale ${CRUI_FORCE_SCALE}
  !endif

  InitPluginsDir
  ${Select} $CRUI_Scale
    ${Case} 200
      !insertmacro CRUI_EXTRACT 200
    ${Case} 175
      !insertmacro CRUI_EXTRACT 175
    ${Case} 150
      !insertmacro CRUI_EXTRACT 150
    ${Case} 125
      !insertmacro CRUI_EXTRACT 125
    ${CaseElse}
      !insertmacro CRUI_EXTRACT 100
  ${EndSelect}
  !insertmacro CRUI_LOADBMP $CRUI_BmpWelcome welcome
  !insertmacro CRUI_LOADBMP $CRUI_BmpInstalling installing
  !insertmacro CRUI_LOADBMP $CRUI_BmpUpdating updating
  !insertmacro CRUI_LOADBMP $CRUI_BmpReady ready
  !insertmacro CRUI_LOADBMP $CRUI_BmpCheckOn check-on
  !insertmacro CRUI_LOADBMP $CRUI_BmpCheckOff check-off

  !insertmacro CRUI_FONT $CRUI_FontUI "Segoe UI" 13 400
  !insertmacro CRUI_FONT $CRUI_FontBadge "Segoe UI" 11 700
  !insertmacro CRUI_FONT $CRUI_FontMono "Consolas" 12 400

  ; Resize the window so its client area is 720x480 at the asset scale, centred
  ; on the work area of its monitor.
  !insertmacro CRUI_PX $1 720
  !insertmacro CRUI_PX $2 480
  System::Call '*(i, i, i, i) p.r3'
  System::Call 'user32::GetWindowRect(p $HWNDPARENT, p r3)'
  System::Call '*$3(i .r4, i .r5, i .r6, i .r7)'
  IntOp $8 $6 - $4
  IntOp $9 $7 - $5
  System::Call 'user32::GetClientRect(p $HWNDPARENT, p r3)'
  System::Call '*$3(i, i, i .r6, i .r7)'
  System::Free $3
  IntOp $8 $8 - $6
  IntOp $9 $9 - $7
  IntOp $8 $8 + $1 ; window width
  IntOp $9 $9 + $2 ; window height
  System::Call 'user32::MonitorFromWindow(p $HWNDPARENT, i 2) p.r3'
  System::Call '*(i 40, i, i, i, i, i, i, i, i, i) p.r4'
  System::Call 'user32::GetMonitorInfoW(p r3, p r4)'
  System::Call '*$4(i, i, i, i, i, i .r5, i .r6, i .r7, i .r0)'
  System::Free $4
  IntOp $7 $7 - $5
  IntOp $7 $7 - $8
  IntOp $7 $7 / 2
  IntOp $5 $5 + $7 ; x
  IntOp $0 $0 - $6
  IntOp $0 $0 - $9
  IntOp $0 $0 / 2
  IntOp $6 $6 + $0 ; y
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r5, i r6, i r8, i r9, i 0x14)'

  ; Pages are created at the rectangle of control 1018: make it the whole client area.
  GetDlgItem $3 $HWNDPARENT 1018
  System::Call 'user32::SetWindowPos(p r3, p 0, i 0, i 0, i r1, i r2, i 0x14)'

  ; Move the stock buttons, header and branding out of view. The buttons stay
  ; alive (NSIS drives them and Enter/Esc still work); clicks on the bitmap call them.
  ${ForEach} $4 1 3 + 1
    GetDlgItem $3 $HWNDPARENT $4
    System::Call 'user32::SetWindowPos(p r3, p 0, i -4000, i -4000, i 0, i 0, i 0x15)'
  ${Next}
  !insertmacro CRUI_HIDE_OUTER 1028
  !insertmacro CRUI_HIDE_OUTER 1256
  !insertmacro CRUI_HIDE_OUTER 1034
  !insertmacro CRUI_HIDE_OUTER 1035
  !insertmacro CRUI_HIDE_OUTER 1036
  !insertmacro CRUI_HIDE_OUTER 1037
  !insertmacro CRUI_HIDE_OUTER 1038
  !insertmacro CRUI_HIDE_OUTER 1039
  !insertmacro CRUI_HIDE_OUTER 1044
  !insertmacro CRUI_HIDE_OUTER 1045
  SetCtlColors $HWNDPARENT ${CRUI_TEXT} ${CRUI_BG}

  ; Dark title bar (Windows 10 20H1+), and the exact chrome colour on Windows 11.
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 20, *i 1, i 4)'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 35, *i ${CRUI_CAPTION_CR}, i 4)'
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 36, *i ${CRUI_CAPTIONTXT_CR}, i 4)'

  StrCpy $CRUI_WelcomeShown 0
  StrCpy $CRUI_DesktopShortcut 1
  StrCpy $CRUI_StartAtLogin 1
  StrCpy $CRUI_LaunchApp 1
  StrCpy $CRUI_UpdateMode 0
  StrCpy $CRUI_OldVersion ""
FunctionEnd

; ── Welcome ───────────────────────────────────────────────────────────────

!macro CRUI_PAGE_WELCOME
  Page custom CRUI.WelcomeCreate CRUI.WelcomeLeave
!macroend

Function CRUI.WelcomeCreate
  Call ${CRUI_WELCOME_PRE}

  nsDialogs::Create 1018
  Pop $CRUI_Page
  ${If} $CRUI_Page == error
    Abort
  ${EndIf}
  SetCtlColors $CRUI_Page ${CRUI_TEXT} ${CRUI_BG}

  ; version badge text
  !insertmacro CRUI_PX $R1 284
  !insertmacro CRUI_PX $R2 34
  !insertmacro CRUI_PX $R3 108
  !insertmacro CRUI_PX $R4 16
  ${NSD_CreateLabel} $R1 $R2 $R3 $R4 "${CRUI_VERSION_TEXT}"
  Pop $0
  SetCtlColors $0 ${CRUI_BADGE_TEXT} ${CRUI_BADGE_BG}
  SendMessage $0 ${WM_SETFONT} $CRUI_FontBadge 1

  ; install path
  !insertmacro CRUI_PX $R1 327
  !insertmacro CRUI_PX $R2 271
  !insertmacro CRUI_PX $R3 250
  !insertmacro CRUI_PX $R4 17
  ${NSD_CreateText} $R1 $R2 $R3 $R4 "$INSTDIR"
  Pop $CRUI_PathEdit
  !insertmacro CRUI_FLATTEN $CRUI_PathEdit
  SetCtlColors $CRUI_PathEdit ${CRUI_TEXT2} ${CRUI_FIELD}
  SendMessage $CRUI_PathEdit ${WM_SETFONT} $CRUI_FontMono 1

  !insertmacro CRUI_CHECKBOX $CRUI_Check1 262 334 $CRUI_DesktopShortcut CRUI.ToggleDesktop
  !insertmacro CRUI_CHECKBOX $CRUI_Check2 262 362 $CRUI_StartAtLogin CRUI.ToggleLogin
  !insertmacro CRUI_BACKGROUND $CRUI_BmpWelcome CRUI.WelcomeClick
  ${NSD_CreateTimer} CRUI.Repaint 30

  nsDialogs::Show
FunctionEnd

Function CRUI.ToggleDesktop
  Pop $0
  IntOp $CRUI_DesktopShortcut 1 - $CRUI_DesktopShortcut
  !insertmacro CRUI_SETCHECK $CRUI_Check1 $CRUI_DesktopShortcut
FunctionEnd

Function CRUI.ToggleLogin
  Pop $0
  IntOp $CRUI_StartAtLogin 1 - $CRUI_StartAtLogin
  !insertmacro CRUI_SETCHECK $CRUI_Check2 $CRUI_StartAtLogin
FunctionEnd

Function CRUI.WelcomeClick
  Pop $0
  Call CRUI.CursorPos
  !insertmacro CRUI_IF_HIT 600 430 700 466
    Call CRUI.Next
  ${EndIf}
  !insertmacro CRUI_IF_HIT 498 430 590 466
    Call CRUI.Cancel
  ${EndIf}
  !insertmacro CRUI_IF_HIT 592 264 670 294
    Call CRUI.Browse
  ${EndIf}
  !insertmacro CRUI_IF_HIT 262 330 500 356
    Push $0
    Call CRUI.ToggleDesktop
  ${EndIf}
  !insertmacro CRUI_IF_HIT 262 358 500 384
    Push $0
    Call CRUI.ToggleLogin
  ${EndIf}
FunctionEnd

Function CRUI.Browse
  ${NSD_GetText} $CRUI_PathEdit $0
  nsDialogs::SelectFolderDialog "$(^DirBrowseText)" "$0"
  Pop $0
  ${If} $0 == error
  ${OrIf} $0 == ""
    Return
  ${EndIf}
  ; Install into a product folder inside the chosen folder, as the stock page does.
  StrLen $1 "${CRUI_FOLDER_NAME}"
  StrCpy $2 $0 "" -$1
  ${If} $2 != "${CRUI_FOLDER_NAME}"
    StrCpy $3 $0 "" -1
    ${If} $3 == "\"
      StrCpy $0 "$0${CRUI_FOLDER_NAME}"
    ${Else}
      StrCpy $0 "$0\${CRUI_FOLDER_NAME}"
    ${EndIf}
  ${EndIf}
  ${NSD_SetText} $CRUI_PathEdit $0
FunctionEnd

Function CRUI.WelcomeLeave
  ${NSD_GetText} $CRUI_PathEdit $0
  ; trim trailing backslashes
  ${Do}
    StrCpy $1 $0 "" -1
    ${If} $1 != "\"
      ${ExitDo}
    ${EndIf}
    StrCpy $0 $0 -1
  ${Loop}
  StrCpy $1 $0 2 1 ; "C:\..." -> ":\"
  StrCpy $2 $0 2   ; "\\server\..." -> "\\"
  ${If} $1 != ":\"
  ${AndIf} $2 != "\\"
    MessageBox MB_ICONEXCLAMATION|MB_OK "Please choose a full folder path to install into."
    Abort
  ${EndIf}
  StrCpy $INSTDIR $0
  StrCpy $CRUI_WelcomeShown 1
FunctionEnd

; ── Installing ────────────────────────────────────────────────────────────

!macro CRUI_INSTFILES_SHOW
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW CRUI.InstFilesShow
!macroend

Function CRUI.InstFilesShow
  FindWindow $CRUI_Page "#32770" "" $HWNDPARENT
  !insertmacro CRUI_PX $1 720
  !insertmacro CRUI_PX $2 480
  System::Call 'user32::SetWindowPos(p $CRUI_Page, p 0, i 0, i 0, i r1, i r2, i 0x14)'

  ; status text
  GetDlgItem $3 $CRUI_Page 1006
  !insertmacro CRUI_PLACE $3 262 156 424 18
  SetCtlColors $3 ${CRUI_TEXT2} ${CRUI_BG}
  SendMessage $3 ${WM_SETFONT} $CRUI_FontUI 1

  ; progress bar: drop the theme so the accent colours apply
  GetDlgItem $3 $CRUI_Page 1004
  System::Call 'uxtheme::SetWindowTheme(p r3, w " ", w " ")'
  !insertmacro CRUI_FLATTEN $3
  !insertmacro CRUI_PLACE $3 262 182 424 8
  SendMessage $3 0x409 0 ${CRUI_ACCENT_CR}   ; PBM_SETBARCOLOR
  SendMessage $3 0x2001 0 ${CRUI_TRACK_CR}   ; PBM_SETBKCOLOR

  ; log, always visible. It sits in a clipping container that is one scrollbar
  ; narrower than the list, so the list still scrolls to the newest line but
  ; its scrollbar stays out of view.
  GetDlgItem $3 $CRUI_Page 1027
  ShowWindow $3 ${SW_HIDE}
  GetDlgItem $3 $CRUI_Page 1016
  !insertmacro CRUI_FLATTEN $3
  !insertmacro CRUI_PX $4 274
  !insertmacro CRUI_PX $5 216
  !insertmacro CRUI_PX $6 400
  !insertmacro CRUI_PX $7 116
  ; WS_CHILD|WS_VISIBLE|WS_CLIPSIBLINGS|WS_CLIPCHILDREN
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x56000000, i r4, i r5, i r6, i r7, p $CRUI_Page, p 0, p 0, p 0) p.r8'
  SetCtlColors $8 ${CRUI_TEXT2} 0x0F0C17
  System::Call 'user32::SetParent(p r3, p r8)'
  ; The list draws its scrollbar at the window's real DPI, which can be higher
  ; than the asset scale (e.g. 110% uses the 100% art), so measure at that DPI.
  StrCpy $9 0
  System::Call 'user32::GetDpiForWindow(p $CRUI_Page) i.r9'
  ${If} $9 < 96
    IntOp $9 $CRUI_Scale * 96
    IntOp $9 $9 / 100
  ${EndIf}
  StrCpy $0 0
  System::Call 'user32::GetSystemMetricsForDpi(i 2, i r9) i.r0'
  ${If} $0 = 0
    System::Call 'user32::GetSystemMetrics(i 2) i.r0'
  ${EndIf}
  IntOp $0 $0 + $6
  System::Call 'user32::SetWindowPos(p r3, p 0, i 0, i 0, i r0, i r7, i 0x14)'
  SendMessage $3 0x1001 0 ${CRUI_LOG_CR}      ; LVM_SETBKCOLOR
  SendMessage $3 0x1026 0 ${CRUI_LOG_CR}      ; LVM_SETTEXTBKCOLOR
  SendMessage $3 0x1024 0 ${CRUI_LOGTEXT_CR}  ; LVM_SETTEXTCOLOR
  SendMessage $3 ${WM_SETFONT} $CRUI_FontMono 1
  IntOp $6 $6 - 2
  SendMessage $3 0x101E 0 $6                  ; LVM_SETCOLUMNWIDTH: fit the visible width
  ShowWindow $3 ${SW_SHOW}

  ; Updating: version badge text inside the pill drawn on the Updating art
  ${If} $CRUI_UpdateMode = 1
    ${If} $CRUI_OldVersion != ""
    ${AndIf} $CRUI_OldVersion != "${CRUI_APP_VERSION}"
      StrCpy $0 "UPDATING  $CRUI_OldVersion  ${U+2192}  ${CRUI_APP_VERSION}"
    ${Else}
      StrCpy $0 "UPDATING TO ${CRUI_APP_VERSION}"
    ${EndIf}
    !insertmacro CRUI_PX $4 284
    !insertmacro CRUI_PX $5 34
    !insertmacro CRUI_PX $6 204
    !insertmacro CRUI_PX $7 16
    ; WS_CHILD|WS_VISIBLE|WS_CLIPSIBLINGS
    System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w r0, i 0x54000000, i r4, i r5, i r6, i r7, p $CRUI_Page, p 0, p 0, p 0) p.r3'
    SetCtlColors $3 ${CRUI_BADGE_TEXT} ${CRUI_BADGE_BG}
    SendMessage $3 ${WM_SETFONT} $CRUI_FontBadge 1
  ${EndIf}

  ; background bitmap (WS_CHILD|WS_VISIBLE|WS_CLIPSIBLINGS|SS_BITMAP), created
  ; last and sent to the bottom of the z-order
  !insertmacro CRUI_PX $1 720
  !insertmacro CRUI_PX $2 480
  System::Call 'user32::CreateWindowExW(i 0, w "STATIC", w "", i 0x5400000E, i 0, i 0, i r1, i r2, p $CRUI_Page, p 0, p 0, p 0) p.r3'
  ${If} $CRUI_UpdateMode = 1
    SendMessage $3 ${STM_SETIMAGE} ${IMAGE_BITMAP} $CRUI_BmpUpdating
  ${Else}
    SendMessage $3 ${STM_SETIMAGE} ${IMAGE_BITMAP} $CRUI_BmpInstalling
  ${EndIf}
  System::Call 'user32::SetWindowPos(p r3, p 1, i 0, i 0, i 0, i 0, i 0x13)'
FunctionEnd

; Is the Run entry VALUE turned off in Windows Startup Apps? -> $R1 (1/0).
; Windows keeps that switch in a binary value whose first byte is odd when off.
; A macro, not a function: an installer that never calls a function fails
; electron-builder's warnings-as-errors build.
!macro CRUI_IS_STARTUP_DISABLED VALUE
  StrCpy $R1 0
  System::Call '*(i 0, i 0, i 0, i 0) p.R2'
  System::Call '*(i 16) p.R3'
  ; HKEY_CURRENT_USER, RRF_RT_REG_BINARY
  System::Call 'advapi32::RegGetValueW(p 0x80000001, w "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run", w "${VALUE}", i 0x8, p 0, p R2, p R3) i.R4'
  ${If} $R4 = 0
    System::Call '*$R2(&i1 .R4)'
    IntOp $R1 $R4 & 1
  ${EndIf}
  System::Free $R2
  System::Free $R3
!macroend

; ── Ready ─────────────────────────────────────────────────────────────────

!macro CRUI_PAGE_READY
  Page custom CRUI.ReadyCreate CRUI.ReadyLeave
!macroend

Function CRUI.ReadyCreate
  Call ${CRUI_READY_PRE}

  nsDialogs::Create 1018
  Pop $CRUI_Page
  ${If} $CRUI_Page == error
    Abort
  ${EndIf}
  SetCtlColors $CRUI_Page ${CRUI_TEXT} ${CRUI_BG}
  !insertmacro CRUI_CHECKBOX $CRUI_CheckLaunch 262 230 $CRUI_LaunchApp CRUI.ToggleLaunch
  !insertmacro CRUI_BACKGROUND $CRUI_BmpReady CRUI.ReadyClick
  ${NSD_CreateTimer} CRUI.Repaint 30
  nsDialogs::Show
FunctionEnd

Function CRUI.ToggleLaunch
  Pop $0
  IntOp $CRUI_LaunchApp 1 - $CRUI_LaunchApp
  !insertmacro CRUI_SETCHECK $CRUI_CheckLaunch $CRUI_LaunchApp
FunctionEnd

Function CRUI.ReadyClick
  Pop $0
  Call CRUI.CursorPos
  !insertmacro CRUI_IF_HIT 600 430 700 466
    Call CRUI.Next
  ${EndIf}
  !insertmacro CRUI_IF_HIT 262 226 460 252
    Push $0
    Call CRUI.ToggleLaunch
  ${EndIf}
FunctionEnd

Function CRUI.ReadyLeave
  ${If} $CRUI_LaunchApp = 1
    Call ${CRUI_LAUNCH_FUNC}
  ${EndIf}
FunctionEnd

!endif ; CRUI_INCLUDED
