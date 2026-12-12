// The app's settings are in app.json. This adds the one that depends on a file a developer may not have: Firebase's
// google-services.json, which the app's own build needs to receive notifications. It names the Firebase project
// and holds no secret, but it is the project owner's to add (docs/android.md). Without it the app builds and runs,
// and notifications say they are unavailable.
const { existsSync } = require('node:fs')
const { join } = require('node:path')

module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    ...(existsSync(join(__dirname, 'google-services.json')) ? { googleServicesFile: './google-services.json' } : {}),
  },
})
