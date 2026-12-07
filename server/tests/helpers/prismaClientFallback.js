// Preloaded by `npm test`. When `prisma generate` has not run (offline sandboxes), requiring
// @prisma/client fails with "Cannot find module '.prisma/client/default'" before any test can
// stub the data layer. Provide an inert stand-in ONLY in that case; with a generated client this
// file does nothing.
const path = require("path");
const Module = require("module");
const generatedClientPath = path.join(__dirname, "..", "..", "generated", "prisma", "client");
let generated = true;
try { require.resolve(generatedClientPath); } catch { generated = false; }
if (!generated) {
  const origLoad = Module._load;
  class PrismaClientKnownRequestError extends Error { constructor(m, o = {}) { super(m); this.code = o.code; } }
  const stand = { PrismaClient: class { constructor() { return new Proxy({}, { get: () => { throw new Error("Prisma client not generated (test stand-in)"); } }); } }, Prisma: { PrismaClientKnownRequestError } };
  Module._load = function (request, parent, isMain) {
    if (
      request === "@prisma/client" ||
      request === ".prisma/client/default" ||
      /[\\/]generated[\\/]prisma[\\/]client(?:\.[jt]s)?$/.test(request)
    ) {
      return stand;
    }
    if (parent && parent.filename) {
      const resolved = request.startsWith(".")
        ? path.resolve(path.dirname(parent.filename), request)
        : request;
      if (path.normalize(resolved).startsWith(path.normalize(generatedClientPath))) {
        return stand;
      }
    }
    return origLoad.call(this, request, parent, isMain);
  };
}
