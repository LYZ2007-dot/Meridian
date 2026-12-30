$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$iconsDir = Join-Path $root 'src\icons'
$iosAssets = Join-Path $root 'ios\Zhaomu\Assets.xcassets'
$iosWeb = Join-Path $root 'ios\Zhaomu\Web'
$iosWebIcons = Join-Path $iosWeb 'icons'

$null = New-Item -Path $iconsDir -ItemType Directory -Force
$null = New-Item -Path $iosWebIcons -ItemType Directory -Force

$specs = @(
  @{ id = 'sundial'; appIconSet = 'AppIcon' },
  @{ id = 'sunbeam'; appIconSet = 'AppIcon-Sunbeam' },
  @{ id = 'linen';   appIconSet = 'AppIcon-Linen' },
  @{ id = 'washi';   appIconSet = 'AppIcon-Washi' }
)

$icoSizes = @(16, 24, 32, 48, 64, 128, 256)
$pwaSizes = @(180, 192, 512)

$jpegCodec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' } | Select-Object -First 1

function New-ResizedBitmap([System.Drawing.Image]$src, [int]$size, [System.Drawing.Imaging.PixelFormat]$format) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, $format)
  $bmp.SetResolution(96, 96)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  try {
    $g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceCopy
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $attrs = New-Object System.Drawing.Imaging.ImageAttributes
    try {
      $attrs.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
      $destRect = New-Object System.Drawing.Rectangle(0, 0, $size, $size)
      $g.DrawImage($src, $destRect, 0, 0, $src.Width, $src.Height, [System.Drawing.GraphicsUnit]::Pixel, $attrs)
    } finally {
      $attrs.Dispose()
    }
  } finally {
    $g.Dispose()
  }
  return $bmp
}

function New-RoundedPath([float]$x, [float]$y, [float]$w, [float]$h, [float]$r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2.0
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function New-RoundedPngBytes([System.Drawing.Image]$src, [int]$size) {
  $square = New-ResizedBitmap $src $size ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $rounded = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $rounded.SetResolution(96, 96)
  try {
    $g = [System.Drawing.Graphics]::FromImage($rounded)
    try {
      $g.Clear([System.Drawing.Color]::Transparent)
      $g.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver
      $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $radius = [float]([Math]::Max(2.0, $size * 0.18))
      $path = New-RoundedPath 0.0 0.0 ([float]$size) ([float]$size) $radius
      $brush = New-Object System.Drawing.TextureBrush($square)
      try {
        $g.FillPath($brush, $path)
      } finally {
        $brush.Dispose()
        $path.Dispose()
      }
    } finally {
      $g.Dispose()
    }
    $ms = New-Object System.IO.MemoryStream
    try {
      $rounded.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
      return $ms.ToArray()
    } finally {
      $ms.Dispose()
    }
  } finally {
    $rounded.Dispose()
    $square.Dispose()
  }
}

function Write-MultiSizeIco([string]$outPath, [int[]]$sizes, [object[]]$frames) {
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  try {
    # ICONDIR header
    $bw.Write([UInt16]0)
    $bw.Write([UInt16]1)
    $bw.Write([UInt16]$sizes.Length)
    $offset = 6 + 16 * $sizes.Length
    for ($i = 0; $i -lt $sizes.Length; $i++) {
      $dim = $sizes[$i]
      $bytes = [byte[]]$frames[$i]
      $bDim = if ($dim -ge 256) { [byte]0 } else { [byte]$dim }
      $bw.Write($bDim)               # bWidth
      $bw.Write($bDim)               # bHeight
      $bw.Write([byte]0)             # bColorCount
      $bw.Write([byte]0)             # bReserved
      $bw.Write([UInt16]1)           # wPlanes
      $bw.Write([UInt16]32)          # wBitCount
      $bw.Write([UInt32]$bytes.Length) # dwBytesInRes
      $bw.Write([UInt32]$offset)     # dwImageOffset
      $offset += $bytes.Length
    }
    for ($i = 0; $i -lt $frames.Length; $i++) {
      $bw.Write([byte[]]$frames[$i])
    }
    $bw.Flush()
    [System.IO.File]::WriteAllBytes($outPath, $ms.ToArray())
  } finally {
    $bw.Dispose()
    $ms.Dispose()
  }
}

function Save-Jpeg([System.Drawing.Bitmap]$bmp, [string]$outPath, [long]$quality) {
  $encParams = New-Object System.Drawing.Imaging.EncoderParameters(1)
  $encParams.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, $quality)
  try {
    $bmp.Save($outPath, $jpegCodec, $encParams)
  } finally {
    $encParams.Dispose()
  }
}

$appIconContents = @'
{
  "images": [
    { "filename": "AppIcon.png", "idiom": "universal", "platform": "ios", "size": "1024x1024" }
  ],
  "info": { "author": "xcode", "version": 1 }
}
'@

foreach ($spec in $specs) {
  $id = $spec.id
  $srcPath = Join-Path $iconsDir ($id + '.jpg')
  if (!(Test-Path -LiteralPath $srcPath)) {
    throw "Missing source icon: $srcPath"
  }
  $src = [System.Drawing.Image]::FromFile($srcPath)
  try {
    if ($src.Width -ne 1024 -or $src.Height -ne 1024) {
      throw "Expected 1024x1024 source icon for $id, got $($src.Width)x$($src.Height)"
    }

    # 1. Windows multi-size .ico (rounded 18% alpha mask, PNG frames)
    $frames = @()
    foreach ($sz in $icoSizes) {
      $frames += ,(New-RoundedPngBytes $src $sz)
    }
    $icoPath = Join-Path $iconsDir ($id + '.ico')
    Write-MultiSizeIco $icoPath $icoSizes $frames
    if ($id -eq 'sundial') {
      Copy-Item -LiteralPath $icoPath -Destination (Join-Path $root 'src\Shiyu.ico') -Force
    }

    # 2. Lightweight in-app 128x128 thumbnail (~5-12 KB JPEG)
    $thumb = New-ResizedBitmap $src 128 ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
      $thumbPath = Join-Path $iconsDir ($id + '-128.jpg')
      $q = 92L
      Save-Jpeg $thumb $thumbPath $q
      while ((Get-Item -LiteralPath $thumbPath).Length -gt 12000 -and $q -gt 74L) {
        $q -= 3L
        Save-Jpeg $thumb $thumbPath $q
      }
    } finally {
      $thumb.Dispose()
    }

    # 3. iOS native 1024x1024 opaque 24-bit RGB PNG (no alpha channel, no rounded corners)
    $setDir = Join-Path $iosAssets ($spec.appIconSet + '.appiconset')
    $null = New-Item -Path $setDir -ItemType Directory -Force
    $opaque1024 = New-ResizedBitmap $src 1024 ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
      $opaque1024.Save((Join-Path $setDir 'AppIcon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
    } finally {
      $opaque1024.Dispose()
    }
    [System.IO.File]::WriteAllText((Join-Path $setDir 'Contents.json'), $appIconContents, (New-Object System.Text.UTF8Encoding($false)))

    # 4. PWA opaque full-bleed PNGs (180, 192, 512)
    foreach ($sz in $pwaSizes) {
      $pwaBmp = New-ResizedBitmap $src $sz ([System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
      try {
        $outPng = Join-Path $iosWebIcons ($id + '-' + $sz + '.png')
        $pwaBmp.Save($outPng, [System.Drawing.Imaging.ImageFormat]::Png)
        if ($id -eq 'sundial') {
          Copy-Item -LiteralPath $outPng -Destination (Join-Path $iosWeb ('icon-' + $sz + '.png')) -Force
        }
      } finally {
        $pwaBmp.Dispose()
      }
    }

    $icoBytes = (Get-Item -LiteralPath $icoPath).Length
    $thumbBytes = (Get-Item -LiteralPath (Join-Path $iconsDir ($id + '-128.jpg'))).Length
    Write-Output ("Generated {0}: ico={1}B, thumb128={2}B" -f $id, $icoBytes, $thumbBytes)
  } finally {
    $src.Dispose()
  }
}
