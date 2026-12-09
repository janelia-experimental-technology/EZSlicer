# EZSlicer's app icon: the Send to EZSlicer ribbon icon (jETHangarInventor RibbonIcons.RenderEzSlicer) without its
# Send arrow, centred: the purple tile, the build plate, the part printed under it and a resin drop.
#   powershell -STA -File tools/make-icon.ps1     writes src/assets/app/app-icon.ico, favicon.ico and app-icon.png
param([string]$Out = (Join-Path $PSScriptRoot '..\src\assets\app\app-icon.ico'), [string]$PreviewDir)
Add-Type -AssemblyName PresentationCore, WindowsBase
Add-Type -AssemblyName PresentationFramework
$CC = [System.Windows.Media.ColorConverter]
function Col($c) { [System.Windows.Media.Color]$CC::ConvertFromString($c) }
function Frozen($c) { $b = New-Object System.Windows.Media.SolidColorBrush (Col $c); $b.Freeze(); $b }
function Vertical($t, $bt) { $b = New-Object System.Windows.Media.LinearGradientBrush (Col $t), (Col $bt), 90; $b.Freeze(); $b }
function Geo($d) { $g = [System.Windows.Media.Geometry]::Parse($d); $g.Freeze(); $g }
function P($x, $y) { New-Object System.Windows.Point $x, $y }

function Render([int]$size) {
  $small = $size -lt 24
  $dv = New-Object System.Windows.Media.DrawingVisual
  $g = $dv.RenderOpen()
  $g.PushTransform((New-Object System.Windows.Media.ScaleTransform ($size / 32.0), ($size / 32.0)))
  $g.PushTransform((New-Object System.Windows.Media.TranslateTransform -4, 0))
  $edge = New-Object System.Windows.Media.Pen (Frozen '#5B3FA8'), $(if ($small) { 1.2 } else { 0.9 })
  $r = if ($small) { 4 } else { 5 }
  $g.DrawRoundedRectangle((Vertical '#A98BFF' '#7553E0'), $edge, (New-Object System.Windows.Rect 8.5, 1.5, 23, 28.5), $r, $r)
  $navy = Vertical '#2B3A57' '#16213A'
  $cream = Vertical '#FFF6E6' '#F3DDB8'
  $g.DrawRoundedRectangle($navy, $null, (New-Object System.Windows.Rect 12, 4, 17, $(if ($small) { 4 } else { 3.4 })), 1.2, 1.2)
  if ($small) {
    $g.DrawGeometry($cream, $null, (Geo 'M15.5,8 L25.5,8 L23.5,16 L17.5,16 Z'))
    $g.DrawGeometry($cream, $null, (Geo 'M20.5,19 C22.8,22.2 24,24 24,25.5 A3.5,3.5 0 0 1 17,25.5 C17,24 18.2,22.2 20.5,19 Z'))
  } else {
    $g.DrawGeometry($cream, $null, (Geo 'M15.5,7.4 L25.5,7.4 L24,13 L23,15.8 L18,15.8 L17,13 Z'))
    $layer = New-Object System.Windows.Media.Pen (Frozen '#D9C2A0'), 0.6
    $g.DrawLine($layer, (P 16.6 10.2), (P 24.4 10.2))
    $g.DrawLine($layer, (P 17.2 13), (P 23.8 13))
    $g.DrawGeometry($cream, $null, (Geo 'M20.5,18.6 C22.6,21.6 23.8,23.4 23.8,25 A3.3,3.3 0 0 1 17.2,25 C17.2,23.4 18.4,21.6 20.5,18.6 Z'))
  }
  $g.Pop(); $g.Pop(); $g.Close()
  $bmp = New-Object System.Windows.Media.Imaging.RenderTargetBitmap $size, $size, 96, 96, ([System.Windows.Media.PixelFormats]::Pbgra32)
  $bmp.Render($dv)
  $enc = New-Object System.Windows.Media.Imaging.PngBitmapEncoder
  $enc.Frames.Add([System.Windows.Media.Imaging.BitmapFrame]::Create($bmp))
  $ms = New-Object System.IO.MemoryStream
  $enc.Save($ms)
  , $ms.ToArray()
}

$sizes = 16, 24, 32, 48, 64, 128, 256
$pngs = foreach ($s in $sizes) { , (Render $s) }
if ($PreviewDir) { for ($i = 0; $i -lt $sizes.Count; $i++) { [IO.File]::WriteAllBytes((Join-Path $PreviewDir "ezs-new-$($sizes[$i]).png"), $pngs[$i]) } }
$fs = [IO.File]::Create($Out)
$w = New-Object IO.BinaryWriter $fs
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$sizes.Count)
$off = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $s = $sizes[$i]; $d = $pngs[$i]
  $w.Write([byte]($s % 256)); $w.Write([byte]($s % 256)); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([UInt16]1); $w.Write([UInt16]32); $w.Write([UInt32]$d.Length); $w.Write([UInt32]$off)
  $off += $d.Length
}
foreach ($d in $pngs) { $w.Write($d) }
$w.Close()
Copy-Item $Out (Join-Path (Split-Path $Out) 'favicon.ico') -Force
[IO.File]::WriteAllBytes((Join-Path (Split-Path $Out) 'app-icon.png'), $pngs[$sizes.Count - 1])
"wrote $Out, favicon.ico and app-icon.png"

