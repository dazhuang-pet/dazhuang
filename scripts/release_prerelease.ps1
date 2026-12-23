<#
.SYNOPSIS
  一键验证并推送 DeskBoy Pre-release 标签（触发 GitHub Actions 编译并发布预发布版本）。
.EXAMPLE
  pwsh -File scripts/release_prerelease.ps1 -Tag v3.0.0-0-Dev.01
#>
param(
  [string]$Tag = "v3.0.0-0-Dev.01",
  [string]$Remote = "origin",
  [switch]$DryRun
)

$ErrorActionPreference = "Stop"

Write-Host "=== 1. 运行前端架构与回归测试 ===" -ForegroundColor Cyan
node scripts/test_seat_toggle.mjs
node scripts/test_refactor_suite.mjs

Write-Host "=== 2. 校验版本号与安卓镜像一致性 ===" -ForegroundColor Cyan
if (Get-Command bash -ErrorAction SilentlyContinue) {
  bash scripts/verify_version.sh $Tag
} else {
  Write-Warning "未检测到 bash，跳过本地 verify_version.sh（GitHub Actions 将再次校验）"
}

Write-Host "=== 3. 检查本地 Rust 编译（若已安装 cargo） ===" -ForegroundColor Cyan
if (Get-Command cargo -ErrorAction SilentlyContinue) {
  Push-Location src-tauri
  try {
    cargo check
  } finally {
    Pop-Location
  }
} else {
  Write-Warning "未检测到 cargo，跳过本地编译检查"
}

Write-Host "=== 4. 检查 Git 状态与标签 ===" -ForegroundColor Cyan
$dirty = git status --porcelain
if ($dirty) {
  Write-Host "检测到未提交改动：" -ForegroundColor Yellow
  git status --short
  throw "请先 commit 所有改动后再执行发布脚本。"
}

if ($DryRun) {
  Write-Host "[DryRun] 将创建并推送标签 $Tag 至 $Remote（build-windows.yml 将自动标记为 Pre-release）" -ForegroundColor Green
  exit 0
}

git tag -a $Tag -m "DeskBoy $Tag (pre-release)"
git push $Remote HEAD
git push $Remote $Tag

Write-Host "已推送 $Tag！GitHub Actions 将自动构建并发布为 Pre-release。" -ForegroundColor Green
Write-Host "可用 'gh run watch' 查看实时构建进度。" -ForegroundColor DarkGray
