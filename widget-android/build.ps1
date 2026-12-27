# Baut das Android-Widget und legt die fertige Datei nach docs\widget\ (von dort lädt man sie in der Wetter-App).
# Werkzeuge und Schlüssel liegen außerhalb des Repos in AndroidBuild. Ohne denselben Schlüssel lassen sich installierte Widgets nicht aktualisieren.
$ErrorActionPreference = 'Stop'
$ab = "$env:USERPROFILE\AndroidBuild"; $key = "$ab\schluessel\wetter-konsens-widget.jks"; $pw = "$ab\schluessel\wetter-konsens-widget.txt"
$env:JAVA_HOME = "$ab\jdk17"; $env:ANDROID_HOME = "$ab\sdk"
if (-not (Test-Path $key)) {
  New-Item -ItemType Directory -Force "$ab\schluessel" | Out-Null
  [IO.File]::WriteAllText($pw, [guid]::NewGuid().ToString('N'))
  $env:WK_KEYPASS = [IO.File]::ReadAllText($pw)
  $ErrorActionPreference = 'Continue'
  & "$ab\jdk17\bin\keytool.exe" -genkeypair -keystore $key -storepass:env WK_KEYPASS -keypass:env WK_KEYPASS -alias widget -keyalg RSA -keysize 3072 -validity 12000 -dname "CN=Wetter-Konsens Widget" 2>$null
}
$env:WK_KEYSTORE = $key; $env:WK_KEYPASS = [IO.File]::ReadAllText($pw)
$ErrorActionPreference = 'Continue'
$out = "$ab\out\wetter-konsens-widget"
& "$ab\gradle-8.7\bin\gradle.bat" -p $PSScriptRoot --project-cache-dir "$out\cache" "-PoutDir=$out\app" --console=plain testReleaseUnitTest assembleRelease
if ($LASTEXITCODE -ne 0) { exit 1 }
New-Item -ItemType Directory -Force "$PSScriptRoot\..\docs\widget" | Out-Null
Copy-Item "$out\app\outputs\apk\release\app-release.apk" "$PSScriptRoot\..\docs\widget\wetter-konsens-widget.apk" -Force
"Fertig: docs\widget\wetter-konsens-widget.apk"
