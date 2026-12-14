// Lets the iPhone build start continued processing tasks (modules/impulse-background): iOS runs only the task
// identifiers an app lists in its Info.plist, and each task Impulse starts is named after the bundle with ".work."
// and a fresh id, so the listing is that prefix with a wildcard.
const { withInfoPlist } = require('expo/config-plugins')

module.exports = function withBackgroundWork(config) {
  return withInfoPlist(config, (c) => {
    const id = `${c.ios?.bundleIdentifier ?? 'you.impulse.app'}.work.*`
    const listed = Array.isArray(c.modResults.BGTaskSchedulerPermittedIdentifiers) ? c.modResults.BGTaskSchedulerPermittedIdentifiers : []
    if (!listed.includes(id)) c.modResults.BGTaskSchedulerPermittedIdentifiers = [...listed, id]
    return c
  })
}
