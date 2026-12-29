# Android SDK / NDK / emulator for Lapis Android work.
# Built with nixpkgs androidenv (NixOS-native: wrapped binaries, no nix-ld, nothing system wide):
#   NIXPKGS_ACCEPT_ANDROID_SDK_LICENSE=1 nix build --impure -f tools/platform-env/android.nix -o ~/toolchains/android
# The license variable is the explicit acceptance of the Android SDK license (androidenv refuses to build without it).
{ pkgs ? import <nixpkgs> { config = { allowUnfree = true; android_sdk.accept_license = true; }; } }:
let
  android = pkgs.androidenv.composeAndroidPackages {
    # android-29 = the binding baseline (android.jar API 29); android-35 = compileSdk / emulator image.
    platformVersions = [ "29" "35" ];
    buildToolsVersions = [ "35.0.0" ];        # d8, aapt2, zipalign, apksigner
    platformToolsVersion = "37.0.3";          # adb
    includeNDK = true;
    ndkVersions = [ "27.2.12479018" ];        # r27c (LTS): aarch64 + x86_64 sysroots, clang, lld
    includeEmulator = true;
    includeSystemImages = true;
    systemImageTypes = [ "default" ];         # AOSP image: no Play / GMS
    abiVersions = [ "x86_64" ];               # runs under KVM
    includeSources = false;
    useGoogleAPIs = false;
  };
in pkgs.symlinkJoin {
  name = "lith-android-env";
  paths = [ android.androidsdk pkgs.jdk21_headless ];
  passthru = { inherit android; };
}
