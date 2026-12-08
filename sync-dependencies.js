'use strict';
const fs = require('fs');
const path = require('path');

/* Run by sync-web.js (npm run sync), so everything here is redone on every
   sync and survives every `npm install`. */
module.exports = function syncDependencies() {
  // Keep the plain-script entry point derived from the installed, pinned package.
  const target = path.join(__dirname, 'vendor/unity-ads.js');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(require.resolve('@politecarrot/capacitor-unity-ads'), target);

  patchInAppReviewGradle();
};

/* Android Gradle Plugin 9 refuses getDefaultProguardFile('proguard-android.txt')
   ("no longer supported"), and @capacitor-community/in-app-review 8.0.0 still
   names it in its android/build.gradle, so the Android build fails. Its
   release block has minifyEnabled false, so pointing it at
   proguard-android-optimize.txt changes nothing but the build passing.
   Rewritten on every sync because npm install puts the original back.
   Only on AGP 9 and later: older versions accept the original line. */
function patchInAppReviewGradle() {
  const gradle = path.join(__dirname, 'node_modules/@capacitor-community/in-app-review/android/build.gradle');
  if (!fs.existsSync(gradle)) return;
  if (agpMajor() < 9) return;
  const before = fs.readFileSync(gradle, 'utf8');
  const after = before.replace(/getDefaultProguardFile\('proguard-android\.txt'\)/g,
    "getDefaultProguardFile('proguard-android-optimize.txt')");
  if (after !== before) {
    fs.writeFileSync(gradle, after);
    console.log('sync-dependencies: patched in-app-review build.gradle for AGP 9 (proguard-android-optimize.txt)');
  }
}

/* The Android Gradle Plugin's major version from android/build.gradle, or 0
   if it cannot be read (no android project, or an unexpected format). */
function agpMajor() {
  try {
    const root = fs.readFileSync(path.join(__dirname, 'android/build.gradle'), 'utf8');
    const m = root.match(/com\.android\.tools\.build:gradle:(\d+)/);
    return m ? Number(m[1]) : 0;
  } catch (e) {
    return 0;
  }
}

module.exports.patchInAppReviewGradle = patchInAppReviewGradle;
module.exports.agpMajor = agpMajor;
