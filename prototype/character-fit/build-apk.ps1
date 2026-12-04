$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$androidSource = Join-Path $PSScriptRoot 'android'
$sourceManifestPath = Join-Path $androidSource 'AndroidManifest.xml'
$manifestXml = [xml](Get-Content -LiteralPath $sourceManifestPath -Raw -Encoding UTF8)
$usesSdk = $manifestXml.SelectSingleNode('/manifest/uses-sdk')
$androidNamespace = 'http://schemas.android.com/apk/res/android'
$minSdk = [int]$usesSdk.GetAttribute('minSdkVersion', $androidNamespace)
$targetSdk = [int]$usesSdk.GetAttribute('targetSdkVersion', $androidNamespace)
if ($minSdk -lt 1 -or $targetSdk -lt $minSdk) { throw 'Invalid SDK versions in AndroidManifest.xml' }

$sdk = if ($env:POSA_ANDROID_SDK) { $env:POSA_ANDROID_SDK }
       elseif ($env:ANDROID_HOME) { $env:ANDROID_HOME }
       else { $env:ANDROID_SDK_ROOT }
$jdk = if ($env:POSA_ANDROID_JDK) { $env:POSA_ANDROID_JDK }
       else { $env:JAVA_HOME }
$buildToolsVersion = if ($env:POSA_ANDROID_BUILD_TOOLS) { $env:POSA_ANDROID_BUILD_TOOLS } else { "$targetSdk.0.0" }
$bt = Join-Path $sdk "build-tools\$buildToolsVersion"
$androidJar = Join-Path $sdk "platforms\android-$targetSdk\android.jar"
foreach ($file in @($androidJar, "$bt\aapt2.exe", "$bt\d8.bat", "$bt\zipalign.exe", "$bt\apksigner.bat", "$jdk\bin\javac.exe")) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Missing Android build dependency: $file" }
}
Write-Host "[sdk] compile/target API $targetSdk, min API $minSdk, Build Tools $buildToolsVersion"

$root = $androidSource
if ($root -match '[^\x20-\x7E]') {
    # aapt2 and zipalign on Windows require an ASCII build directory.
    $stagingParent = if ($env:POSA_ANDROID_STAGE) { $env:POSA_ANDROID_STAGE } else { [IO.Path]::GetTempPath() }
    $root = Join-Path $stagingParent ('posa-android-' + [guid]::NewGuid().ToString('N'))
    if ($root -match '[^\x20-\x7E]') { throw 'POSA_ANDROID_STAGE must point to an ASCII path' }
    New-Item -ItemType Directory -Force $root, "$root\dist" | Out-Null
    foreach ($name in @('res','java','AndroidManifest.xml','debug.keystore')) {
        $source = Join-Path $androidSource $name
        if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination $root -Recurse }
    }
}
New-Item -ItemType Directory -Force "$root\dist" | Out-Null
$beta = $env:POSA_FRIENDS_BETA -eq '1'
$work = if ($beta) { "$root\build-beta" } else { "$root\build" }
$assets = if ($beta) { "$root\beta-assets" } else { "$root\assets" }
$manifest = "$root\AndroidManifest.xml"
New-Item -ItemType Directory -Force $assets | Out-Null
if ($beta) {
    foreach ($notice in @('POSA_POSE_ASSETS.md', 'POSE_LICENSE_CC0.md')) {
        Copy-Item -LiteralPath (Join-Path "$androidSource\assets" $notice) -Destination $assets -Force
    }
}
$env:JAVA_HOME = $jdk
$env:PATH = "$jdk\bin;$env:PATH"

Write-Host "[1/8] staging assets"
$providerScript = 'import(process.argv[1]).then(()=>console.log(JSON.stringify(globalThis.POSA_AI_PROTOCOL.providers)))'
$registryUrl = ([System.Uri](Join-Path $PSScriptRoot 'ai-protocol.js')).AbsoluteUri
$providerJson = & node -e $providerScript $registryUrl
if ($LASTEXITCODE -ne 0 -or -not $providerJson) { throw 'API provider registry generation failed' }
[IO.File]::WriteAllText((Join-Path $assets 'api-providers.json'), $providerJson)
$reportEndpoint = ''
if ($env:POSA_REPORT_ENDPOINT) {
    $uri = [Uri]::new($env:POSA_REPORT_ENDPOINT, [UriKind]::Absolute)
    if ($uri.Scheme -ne 'https' -or !$uri.Host -or $uri.UserInfo -or $uri.Fragment -or $uri.Query -or $uri.AbsoluteUri.Length -gt 2048) {
        throw 'POSA_REPORT_ENDPOINT must be a fixed HTTPS URL without embedded credentials.'
    }
    $reportEndpoint = $uri.AbsoluteUri
}
[IO.File]::WriteAllText((Join-Path $assets 'ai-report-endpoint.txt'), $reportEndpoint)
# Pin HTML explicitly for an acknowledged candidate. Otherwise build from the live sources.
$release = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'version.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$buildCurrentPage = !$env:POSA_APK_HTML -and !$beta
if ($buildCurrentPage) {
    Write-Host '[assets] building the APK page from current sources'
    $generatedPage = [IO.Path]::GetTempFileName()
    $oldOutput = $env:POSA_HTML_OUTPUT_PATH
    $oldMotion = $env:POSA_WITH_MOTION
    try {
        $env:POSA_HTML_OUTPUT_PATH = $generatedPage
        $env:POSA_WITH_MOTION = '1'
        & node (Join-Path $PSScriptRoot 'build.mjs')
        if ($LASTEXITCODE -ne 0 -or (Get-Item -LiteralPath $generatedPage).Length -eq 0) {
            throw 'Web build failed. Old web assets were not packaged.'
        }
        Copy-Item -LiteralPath $generatedPage -Destination "$assets\index.html" -Force
    } finally {
        $env:POSA_HTML_OUTPUT_PATH = $oldOutput
        $env:POSA_WITH_MOTION = $oldMotion
        Remove-Item -LiteralPath $generatedPage -Force
    }
} else {
    $htmlName = if ($env:POSA_APK_HTML) { $env:POSA_APK_HTML } else { 'posa-beta-1.0.html' }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $htmlName) -Destination "$assets\index.html" -Force
}
$studioTarget = [IO.Path]::GetFullPath("$assets\studio")
$assetsBase = [IO.Path]::GetFullPath($assets)
if (-not $studioTarget.StartsWith($assetsBase + [IO.Path]::DirectorySeparatorChar)) { throw 'Studio path escapes assets' }
if (Test-Path -LiteralPath $studioTarget) { Remove-Item -LiteralPath $studioTarget -Recurse -Force }
New-Item -ItemType Directory -Force $studioTarget | Out-Null
foreach ($runtimeFile in @('index.html','studio.css','studio.mjs','pose-matching.mjs','pose-index.json','reference-analysis.mjs','photo-analysis.mjs','analysis-worker.js','analysis-summary.mjs')) {
    Copy-Item -LiteralPath (Join-Path "$PSScriptRoot\studio" $runtimeFile) -Destination $studioTarget -Force
}
Copy-Item -LiteralPath "$PSScriptRoot\studio\vendor" -Destination $studioTarget -Recurse -Force
$vendorRoot = Join-Path $studioTarget 'vendor'
$vendorManifest = Get-Content -LiteralPath (Join-Path $vendorRoot 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
foreach ($asset in $vendorManifest.files) {
    $assetPath = [IO.Path]::GetFullPath((Join-Path $vendorRoot $asset.file))
    if (-not $assetPath.StartsWith($vendorRoot + [IO.Path]::DirectorySeparatorChar)) { throw 'Vendor asset escapes its directory' }
    if ((Get-Item -LiteralPath $assetPath).Length -ne $asset.bytes -or
        (Get-FileHash -LiteralPath $assetPath -Algorithm SHA256).Hash -ne $asset.sha256) {
        throw ('Vendor asset integrity mismatch: ' + $asset.file)
    }
}
# 角色模型：只拷注册表中标记 ship=true 的模型。默认鱼鱼内嵌在页面。
$registryPath = Join-Path $PSScriptRoot 'models\registry.json'
$registry = Get-Content -LiteralPath $registryPath -Raw -Encoding UTF8 | ConvertFrom-Json
$modelsTarget = Join-Path $assets 'models'
if (Test-Path -LiteralPath $modelsTarget) { Remove-Item -LiteralPath $modelsTarget -Recurse -Force }
New-Item -ItemType Directory -Force $modelsTarget | Out-Null
$shippableModels = @($registry.models | Where-Object { $_.ship })
foreach ($model in $shippableModels) {
    $src = Join-Path $PSScriptRoot ("models\" + (Split-Path -Leaf $model.assetPath))
    if (-not (Test-Path -LiteralPath $src)) { throw "注册表里的模型文件不存在: $src" }
    Copy-Item -LiteralPath $src -Destination (Join-Path $modelsTarget (Split-Path -Leaf $model.assetPath)) -Force
}
$shipped = @(Get-ChildItem -LiteralPath $modelsTarget -File -Filter '*.glb').Count
Write-Host "[assets] character models shipped: $shipped"
if ($shipped -ne $shippableModels.Count) { throw "角色打包数量应为 $($shippableModels.Count)，实际 $shipped" }
$basePath = [IO.Path]::GetFullPath($root)
$workPath = [IO.Path]::GetFullPath($work)
if (-not $workPath.StartsWith($basePath + [IO.Path]::DirectorySeparatorChar)) { throw 'Build path escapes Android workspace' }
if (Test-Path -LiteralPath $workPath) { Remove-Item -LiteralPath $workPath -Recurse -Force }
New-Item -ItemType Directory -Force $work, "$work\classes", "$work\gen" | Out-Null

if ($beta) {
    $release = [pscustomobject]@{ version = '1.0-beta'; androidVersionCode = 1 }
    $sourceManifest = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8
    $manifest = Join-Path $work 'AndroidManifest.xml'
    $betaManifest = $sourceManifest.Replace('package="com.posa.app"', 'package="com.posa.app.beta"').Replace('android:name=".MainActivity"', 'android:name="com.posa.app.MainActivity"').Replace('android:label="Posa"', 'android:label="Posa 内测"')
    $betaManifest = $betaManifest -replace 'android:versionCode="[0-9]+"', 'android:versionCode="1"' -replace 'android:versionName="[^"]+"', 'android:versionName="1.0"'
    [IO.File]::WriteAllText($manifest, $betaManifest)
}

# Windows build-tools can misread non-ASCII project paths passed as arguments.
Push-Location -LiteralPath $root
try {
    Write-Host "[2/8] aapt2 compile"
    & "$bt\aapt2.exe" compile --dir "$root\res" -o "$work\res.zip"
    if ($LASTEXITCODE -ne 0) { throw "aapt2 compile failed" }

    Write-Host "[3/8] aapt2 link"
    & "$bt\aapt2.exe" link -o "$work\base.apk" -I $androidJar `
        --manifest $manifest -A $assets --java "$work\gen" `
        --min-sdk-version $minSdk --target-sdk-version $targetSdk "$work\res.zip"
    if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }
} finally { Pop-Location }

Write-Host "[4/8] javac"
$srcs = @()
$srcs += (Get-ChildItem -Recurse "$root\java" -Filter *.java | ForEach-Object { $_.FullName })
$srcs += (Get-ChildItem -Recurse "$work\gen" -Filter *.java | ForEach-Object { $_.FullName })
$ErrorActionPreference = 'Continue'
& "$jdk\bin\javac.exe" -encoding UTF-8 -nowarn -source 8 -target 8 -classpath $androidJar -d "$work\classes" $srcs
$javacCode = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($javacCode -ne 0) { throw "javac failed ($javacCode)" }

Write-Host "[5/8] d8 dex"
$classes = @(Get-ChildItem -Recurse "$work\classes" -Filter *.class | ForEach-Object { $_.FullName })
$ErrorActionPreference = 'Continue'
& "$bt\d8.bat" --lib $androidJar --release --min-api $minSdk --output $work $classes
$d8Code = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($d8Code -ne 0) { throw "d8 failed ($d8Code)" }

Write-Host "[6/8] package dex"
$unsigned = "$work\unsigned.apk"
Copy-Item "$work\base.apk" $unsigned -Force
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($unsigned, 'Update')
$entry = $zip.GetEntry('classes.dex')
if ($entry) { $entry.Delete() }
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$work\classes.dex", 'classes.dex', [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
$zip.Dispose()

Write-Host "[6b/8] fix assets path separators"
# Windows 版 aapt2 把 assets 子目录写成 'assets\models\...'（反斜杠），
# 而 Android 的 AssetManager 按 'assets/models/...' 查找 —— 直接装机必然 404。
# 这里在 zip 阶段把带反斜杠的条目名改回正斜杠。
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zipFix = [System.IO.Compression.ZipFile]::Open($unsigned, 'Update')
$badEntries = @($zipFix.Entries | Where-Object { $_.FullName.Contains('\') })
$analysisManifest = Get-Content -LiteralPath "$assets\studio\vendor\manifest.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$storedAnalysisModels = @($analysisManifest.analysisModels | ForEach-Object { 'assets/studio/vendor/' + $_.file })
foreach ($entry in $badEntries) {
    $newName = $entry.FullName.Replace('\', '/')
    $tempFile = Join-Path $work ('fix_' + [IO.Path]::GetFileName($newName))
    [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $tempFile, $true)
    # .glb 内部已是压缩格式，二次 deflate 几乎不缩小还极慢：直接不压缩。
    # Store inference weights directly to avoid ZIP inflation on each worker's model load.
    $level = if ($newName.EndsWith('.glb') -or $storedAnalysisModels -contains $newName) { [System.IO.Compression.CompressionLevel]::NoCompression }
              else { [System.IO.Compression.CompressionLevel]::Optimal }
    $entry.Delete()
    $newEntry = $zipFix.CreateEntry($newName, $level)
    $outStream = $newEntry.Open()
    $bytes = [System.IO.File]::ReadAllBytes($tempFile)
    $outStream.Write($bytes, 0, $bytes.Length)
    $outStream.Dispose()
    Remove-Item -LiteralPath $tempFile -Force
}
$zipFix.Dispose()
Write-Host ("[assets] rewrote {0} asset entries with forward slashes" -f $badEntries.Count)

Write-Host "[7/8] zipalign"
Push-Location -LiteralPath $root
try {
    & "$bt\zipalign.exe" -f -p 4 $unsigned "$work\aligned.apk"
    if ($LASTEXITCODE -ne 0) { throw "zipalign failed" }
} finally { Pop-Location }

Write-Host "[8/8] sign"
$ks = "$root\debug.keystore"
if (-not (Test-Path $ks)) {
    $ErrorActionPreference = 'Continue'
    & "$jdk\bin\keytool.exe" -genkeypair -keystore $ks -storepass android -alias androiddebugkey `
        -keypass android -keyalg RSA -keysize 2048 -validity 10000 `
        -dname 'CN=Android Debug,O=Android,C=US' 2>&1 | Out-Null
    $ErrorActionPreference = 'Stop'
    if (-not (Test-Path $ks)) { throw "keytool failed to create keystore" }
}
$tag = if ($env:POSA_APK_TAG) { $env:POSA_APK_TAG }
       elseif ($buildCurrentPage) { $release.version + '-current' }
       else { $release.version }
$out = Join-Path $root ("dist/Posa-" + $tag + "-test.apk")
if (Test-Path $out) { Remove-Item $out -Force }
$ErrorActionPreference = 'Continue'
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:android --key-pass pass:android --out $out "$work\aligned.apk"
$signCode = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
if ($signCode -ne 0) { throw "apksigner failed ($signCode)" }
$ErrorActionPreference = 'Continue'
$verifyOut = & "$bt\apksigner.bat" verify --print-certs $out 2>&1
$verifyCode = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
# Capturing the full verify output first: piping straight into Select-Object -First N
# closes the pipe early, which kills apksigner mid-run and leaves a bogus -1 exit
# code behind an otherwise successful build.
$verifyOut | Select-Object -First 6
if ($verifyCode -ne 0) { throw "apksigner verify failed ($verifyCode)" }

$b = Get-Item $out
Write-Host ("APK OK  {0}  {1:N2} MB" -f $b.FullName, ($b.Length / 1MB))

# qa3d artifacts must never enter the install package
$zipRead = [System.IO.Compression.ZipFile]::OpenRead($out)
$leak = @($zipRead.Entries | Where-Object { $_.FullName -match 'qa3d' })
$zipRead.Dispose()
if ($leak.Count -gt 0) { throw ('qa3d artifacts leaked into APK: ' + (($leak | ForEach-Object { $_.FullName }) -join ', ')) }
Write-Host '[gate] APK contains no qa3d artifacts'
if ($root -ne $androidSource) {
    $destination = Join-Path $androidSource 'dist'
    New-Item -ItemType Directory -Force $destination | Out-Null
    Copy-Item -LiteralPath $out -Destination $destination -Force
    if (Test-Path -LiteralPath "$out.idsig") { Copy-Item -LiteralPath "$out.idsig" -Destination $destination -Force }
}


