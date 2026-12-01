/* Main offline worker. The Firebase push worker imports the same runtime so
 * its root scope can keep push and offline-shell behavior together. */
importScripts("/offline-sw-core.js");
