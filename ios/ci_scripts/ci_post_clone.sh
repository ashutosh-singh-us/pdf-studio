#!/bin/bash
# Xcode Cloud runs this right after it clones the repo, before it resolves packages and builds.
# The Xcode project isn't committed (XcodeGen makes it from project.yml), so generate it here.
set -euo pipefail
cd "$CI_PRIMARY_REPOSITORY_PATH/ios"

# The project has no committed Package.resolved, so let Xcode resolve packages from project.yml.
defaults write com.apple.dt.Xcode IDEPackageOnlyUseVersionsFromResolvedFile -bool NO
defaults write com.apple.dt.Xcode IDEDisableAutomaticPackageResolution -bool NO
# Packages may ship build plugins or macros; Xcode Cloud can't show the "Trust" prompt for them.
defaults write com.apple.dt.Xcode IDESkipPackagePluginFingerprintValidatation -bool YES
defaults write com.apple.dt.Xcode IDESkipMacroFingerprintValidation -bool YES

# Build number: Xcode Cloud's own counter (1, 2, 3...). TestFlight rejects a build number lower than
# an earlier upload of the same version, and scripts/testflight.sh used timestamps (202611251953) for
# 1.0.0, so Xcode Cloud builds start at 1.0.1. Don't mix the two for one version.
{
  echo "// Written by ci_scripts/ci_post_clone.sh in Xcode Cloud."
  echo "CURRENT_PROJECT_VERSION = ${CI_BUILD_NUMBER:-1}"
  # Optional: set DEVELOPMENT_TEAM as an environment variable in the Xcode Cloud workflow.
  if [ -n "${DEVELOPMENT_TEAM:-}" ]; then echo "DEVELOPMENT_TEAM = $DEVELOPMENT_TEAM"; fi
} > Config/Local.xcconfig

if ! command -v xcodegen >/dev/null; then
  brew install xcodegen
fi
xcodegen generate
echo "Generated PDFStudio.xcodeproj (build ${CI_BUILD_NUMBER:-?}, commit ${CI_COMMIT:-?})."
