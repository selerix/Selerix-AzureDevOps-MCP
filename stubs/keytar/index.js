// Stands in for keytar. @azure/msal-node-extensions depends on it for its macOS and Linux token stores,
// which this server doesn't use. The real package needs a download or a C++ toolchain to install, and its
// native add-on can't be bundled. package.json installs this folder in its place.
module.exports = {};
