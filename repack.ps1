# Close Antigravity first. All arguments are forwarded to the shared installer.
$ErrorActionPreference = 'Stop'
$forwardArgs = @($args)
if (($forwardArgs -notcontains '--restore') -and ($forwardArgs -notcontains '--no-backup')) {
  $forwardArgs = @('--no-backup') + $forwardArgs
}
& node (Join-Path $PSScriptRoot 'scripts/deploy.mjs') @forwardArgs
exit $LASTEXITCODE
