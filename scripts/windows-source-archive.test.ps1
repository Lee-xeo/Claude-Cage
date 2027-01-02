#requires -Version 7.0
. (Join-Path $PSScriptRoot 'windows-common.ps1')

# The release request is simulated; Git fetches only from a local fixture.
$root = Join-Path ([IO.Path]::GetTempPath()) ('cage-source-fallback-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($root)
try {
    $git = Get-BuildCommand @('git.exe', 'git')
    $repository = Join-Path $root 'git-fixture'
    Invoke-BuildTool $git @('init', '--quiet', $repository)
    [IO.File]::WriteAllText((Join-Path $repository 'fixture.txt'), 'verified pinned source')
    Invoke-BuildTool $git @('-C', $repository, 'add', 'fixture.txt')
    Invoke-BuildTool $git @('-C', $repository, '-c', 'user.name=Cage test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'source fixture')
    $commit = & $git '-C' $repository 'rev-parse' 'HEAD'
    $prefix = 'source-fixture/'
    $tar = Join-Path $root 'pinned.tar'
    Invoke-BuildTool $git @('-C', $repository, '-c', 'core.autocrlf=false', '-c', 'tar.umask=0002', 'archive', '--format=tar', "--prefix=$prefix", "--output=$tar", $commit)
    $hash = (Get-FileHash -LiteralPath $tar -Algorithm SHA256).Hash.ToLowerInvariant()
    $source = [pscustomobject]@{
        file = 'qemu-source.tar'
        archiveUrl = 'https://example.invalid/source.tar.gz'
        repository = $repository
        commit = $commit
        prefix = $prefix
        hash = $hash
    }

    $compressed = [IO.MemoryStream]::new()
    $gzip = [IO.Compression.GZipStream]::new($compressed, [IO.Compression.CompressionMode]::Compress, $true)
    $wrong = [Text.Encoding]::UTF8.GetBytes('not the pinned tar')
    try { $gzip.Write($wrong, 0, $wrong.Length) } finally { $gzip.Dispose() }
    $wrongTar = $compressed.ToArray()
    $compressed.Dispose()
    function Invoke-WebRequest {
        param($Uri, $OutFile, $TimeoutSec, $MaximumRedirection, $ErrorAction)
        [IO.File]::WriteAllBytes($OutFile, $script:responseBytes)
    }

    # A successful HTTP response can still be malformed or contain another tar.
    $script:responseBytes = [Text.Encoding]::UTF8.GetBytes('<html>error</html>')
    $actual = Get-VerifiedGitArchive $source (Join-Path $root 'invalid-gzip')
    if ((Get-FileHash -LiteralPath $actual -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash) { throw 'Malformed gzip did not fall back to the pinned Git archive.' }

    $script:responseBytes = $wrongTar
    $actual = Get-VerifiedGitArchive $source (Join-Path $root 'wrong-digest')
    if ((Get-FileHash -LiteralPath $actual -Algorithm SHA256).Hash.ToLowerInvariant() -ne $hash) { throw 'Wrong digest did not fall back to the pinned Git archive.' }

    # Neither source is accepted when the fallback also disagrees with the pin.
    $source.hash = '0' * 64
    $cache = Join-Path $root 'both-wrong'
    $rejected = $false
    try { $null = Get-VerifiedGitArchive $source $cache }
    catch { $rejected = $_.Exception.Message -like 'Source archive checksum mismatch*' }
    if (-not $rejected -or (Test-Path -LiteralPath (Join-Path $cache $source.file))) { throw 'A mismatched Git fallback was accepted or cached.' }
    Write-Host 'PASS: malformed gzip and wrong release digest fall back to pinned Git; mismatched fallback is rejected.'
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
