// Signs the release build with the owner's upload key, without the key or its passwords ever being in this
// repository. The Android project is generated (never edited by hand), so the signing is added to it here, each
// time it is generated.
//
// The key's place and passwords are Gradle properties the owner keeps on the machine that builds, in
// ~/.gradle/gradle.properties (docs/android.md says how):
//
//   IMPULSE_UPLOAD_STORE_FILE=/home/you/keys/impulse-upload.jks
//   IMPULSE_UPLOAD_STORE_PASSWORD=...
//   IMPULSE_UPLOAD_KEY_ALIAS=upload
//   IMPULSE_UPLOAD_KEY_PASSWORD=...
//
// Without them a release build is signed with the debug key, as the template does, so it still builds and runs
// on a phone. Google Play refuses such a build, which is the right failure: nothing unsigned by the owner ships.
const { withAppBuildGradle } = require('expo/config-plugins')

const MARK = 'IMPULSE_UPLOAD_STORE_FILE'
const RELEASE = `
        release {
            if (project.hasProperty('${MARK}')) {
                storeFile file(${MARK})
                storePassword IMPULSE_UPLOAD_STORE_PASSWORD
                keyAlias IMPULSE_UPLOAD_KEY_ALIAS
                keyPassword IMPULSE_UPLOAD_KEY_PASSWORD
            }
        }`

/** The generated build file with the release signing added. Throws if the file is not shaped as expected, so a new template is noticed at once. */
function sign(gradle) {
  if (gradle.includes(MARK)) return gradle
  const configs = /signingConfigs \{\n/
  const release = /(buildTypes \{[\s\S]*?release \{[\s\S]*?)signingConfig signingConfigs\.debug/
  if (!configs.test(gradle) || !release.test(gradle)) throw new Error('release-signing: android/app/build.gradle is not shaped as this plugin expects. Update mobile/plugins/release-signing.js.')
  return gradle
    .replace(configs, `signingConfigs {${RELEASE}\n`)
    .replace(release, `$1signingConfig project.hasProperty('${MARK}') ? signingConfigs.release : signingConfigs.debug`)
}

module.exports = (config) => withAppBuildGradle(config, (c) => {
  c.modResults.contents = sign(c.modResults.contents)
  return c
})
module.exports.sign = sign
