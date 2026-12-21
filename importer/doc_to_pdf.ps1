param(
    [Parameter(Mandatory=$true)][string]$InputPath,
    [Parameter(Mandatory=$true)][string]$OutputPdf
)

$ErrorActionPreference = "Stop"
$word = $null
$doc = $null

try {
    $fullIn = (Resolve-Path $InputPath).Path
    $outDir = Split-Path -Parent $OutputPdf
    if ($outDir -and -not (Test-Path $outDir)) {
        New-Item -ItemType Directory -Force -Path $outDir | Out-Null
    }
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    $doc = $word.Documents.Open($fullIn, $false, $true)
    # 17 = wdExportFormatPDF
    $doc.ExportAsFixedFormat($OutputPdf, 17)
    Write-Output "PDF_EXPORT_OK: $OutputPdf (Pages=$($doc.ComputeStatistics(2)))"
} finally {
    if ($doc -ne $null) {
        $doc.Close($false) | Out-Null
        [System.Runtime.InteropServices.Marshal]::ReleaseComObject($doc) | Out-Null
    }
    if ($word -ne $null) {
        $word.Quit() | Out-Null
        [System.Runtime.InteropServices.Marshal]::ReleaseComObject($word) | Out-Null
    }
}
