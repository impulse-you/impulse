// The app reads the conversation's shapes and rules from ../shared, the one copy the server and the web client
// read too. That folder sits outside this project, so Metro is told to watch it, and to look for the packages
// those files import (libphonenumber-js) in this project's own node_modules.
const { getDefaultConfig } = require('expo/metro-config')
const path = require('node:path')

const config = getDefaultConfig(__dirname)
config.watchFolders = [path.resolve(__dirname, '../shared')]
config.resolver.nodeModulesPaths = [path.resolve(__dirname, 'node_modules')]
module.exports = config
