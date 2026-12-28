// Stands in for keytar in the bundle. @azure/msal-node-extensions loads keytar for its macOS and Linux
// token stores, which this server doesn't use, and keytar's native add-on can't be bundled.
module.exports = {};
