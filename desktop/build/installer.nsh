; MyChurch: ajustes do instalador/desinstalador (electron-builder NSIS)

; Antes de instalar, atualizar ou desinstalar: fecha o MyChurch à força.
; (A tela de exibição só se esconde quando mandam fechar; sem isto, o Windows
;  acusava "programa em uso" e a desinstalação dava erro.)
!macro customCheckAppRunning
  nsExec::Exec 'taskkill /f /t /im "${APP_EXECUTABLE_FILENAME}"'
  Pop $0
  Sleep 1000
!macroend

; Ao desinstalar: tira o "Abrir junto com o Windows" e a regra do Firewall.
!macro customUnInstall
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "MyChurch"
  nsExec::Exec 'netsh advfirewall firewall delete rule name="MyChurch"'
  Pop $0
!macroend
