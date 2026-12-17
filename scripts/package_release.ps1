param()
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
node (Join-Path $PSScriptRoot 'build_plugin.cjs') --check
if ($LASTEXITCODE -ne 0) { throw 'Plugin bundle is out of date.' }
$pluginPath = Join-Path $projectRoot 'YetAnotherTranslator.plugin.js'
$pluginText = Get-Content -LiteralPath $pluginPath -Raw -Encoding utf8
$versionMatch = [regex]::Match($pluginText, '@version\s+(\d+\.\d+\.\d+)')
if (-not $versionMatch.Success) { throw 'Plugin version metadata is missing.' }
$version = $versionMatch.Groups[1].Value
$outputFolder = Join-Path $projectRoot 'dist'
New-Item -ItemType Directory -Path $outputFolder -Force | Out-Null
Add-Type -AssemblyName System.IO.Compression.FileSystem

function New-VerifiedArchive([string]$SourceFile, [string]$EntryName, [string]$ArchiveName) {
    $destination = Join-Path $outputFolder $ArchiveName
    $buffer = [IO.MemoryStream]::new()
    try {
        $zip = [IO.Compression.ZipArchive]::new($buffer, 'Create', $true)
        try {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $SourceFile, $EntryName, 'Optimal')
        } finally { $zip.Dispose() }
        $buffer.Position = 0
        $zip = [IO.Compression.ZipArchive]::new($buffer, 'Read', $true)
        try {
            if ($zip.Entries.Count -ne 1 -or $zip.Entries[0].FullName -cne $EntryName) {
                throw "Unexpected contents in $ArchiveName"
            }
            $stream = $zip.Entries[0].Open()
            try { $entryHash = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
            if ($entryHash -ne (Get-FileHash -LiteralPath $SourceFile -Algorithm SHA256).Hash) {
                throw "Archived file differs from $SourceFile"
            }
        } finally { $zip.Dispose() }
        [IO.File]::WriteAllBytes($destination, $buffer.ToArray())
    } finally { $buffer.Dispose() }
    $archiveHash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
    [pscustomobject]@{version=$version; archive=$destination; sha256=$archiveHash; entry=$EntryName; entrySha256=$entryHash.ToLowerInvariant()}
}

# Only ship maintained files. Never include generated snapshots or local custom files.
$glossaries = 'arknights-endfield', 'wuthering-waves', 'silver-palace'
$validate = @'
const path = require('node:path');
const [root, ...names] = process.argv.slice(1);
const {GlossaryStore} = require(path.join(root, 'src/glossary/store.cjs'));
const store = new GlossaryStore();
Promise.all(names.map(async name => {
    const data = await store.load(path.join(root, 'glossaries', name + '.json'));
    if (!data.entries.length) throw new Error('Empty glossary: ' + name);
})).catch(error => { console.error(error); process.exitCode = 1; });
'@
node -e $validate $projectRoot @glossaries
if ($LASTEXITCODE -ne 0) { throw 'Glossary validation failed.' }

$baseName = "Yet-Another-Translator-v$version"
$archives = @(
    New-VerifiedArchive $pluginPath 'YetAnotherTranslator.plugin.js' "$baseName.zip"
    foreach ($name in $glossaries) {
        $source = Join-Path $projectRoot "glossaries/$name.json"
        New-VerifiedArchive $source "YetAnotherTranslator-glossaries/$name.json" "$baseName-glossary-$name.zip"
    }
)
# Keep the five files intended for GitHub together. Leave older versions and
# the local checksum manifest out of this directory.
$promptName = 'GLOSSARY_GENERATION_PROMPT.md'
$promptPath = Join-Path $projectRoot $promptName
Copy-Item -LiteralPath $promptPath -Destination (Join-Path $outputFolder $promptName) -Force
$releaseFolder = Join-Path $outputFolder "v$version"
New-Item -ItemType Directory -Path $releaseFolder -Force | Out-Null
$assets = @($archives.archive) + $promptPath
$checksums = foreach ($file in $assets) {
    $name = [IO.Path]::GetFileName($file)
    $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
    $target = Join-Path $releaseFolder $name
    Copy-Item -LiteralPath $file -Destination $target -Force
    if ($hash -ne (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) {
        throw "Release copy differs from $name"
    }
    "$hash  $name"
}
Set-Content -LiteralPath (Join-Path $outputFolder 'SHA256SUMS.txt') -Value $checksums -Encoding utf8NoBOM
Write-Host "Verified $($assets.Count) GitHub release files in $releaseFolder"
$archives
