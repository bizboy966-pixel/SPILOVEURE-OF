const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const ts = require("typescript");

const read = (relative) => fs.readFileSync(path.join(__dirname, "..", relative), "utf8");
const readRoot = (relative) => fs.readFileSync(path.join(__dirname, "../..", relative), "utf8");

function loadTs(relative, globals = {}) {
  const source = read(relative);
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const moduleBox = { exports: {} };
  vm.runInNewContext(compiled, {
    module: moduleBox,
    exports: moduleBox.exports,
    ...globals,
  });
  return moduleBox.exports;
}

const policy = loadTs("src/uploadPolicy.ts");
const xhrInstances = [];

class MockXhr {
  constructor() {
    this.upload = {};
    this.headers = {};
    xhrInstances.push(this);
  }
  open(method, url) { this.method = method; this.url = url; }
  setRequestHeader(name, value) { this.headers[name] = value; }
  send(body) { this.body = body; }
  emitProgress(loaded, total) {
    this.upload.onprogress?.({ loaded, total, lengthComputable: true });
  }
  respond(status, body) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload();
  }
  fail() { this.onerror(); }
}

const transport = loadTs("src/multipartUpload.ts", { XMLHttpRequest: MockXhr });
const mockFile = (name, size = 1024, type = "") => ({ name, size, type });

test("file policy validates formats without imposing a fixed size ceiling", () => {
  const adsBackend = readRoot("backend/ads.py");
  const contentBackend = readRoot("backend/digital_content.py");
  const marketplaceBackend = readRoot("backend/marketplace.py");
  const allowed = [
    ["image.jpg", policy.UPLOAD_EXTENSIONS.admin.image],
    ["video.m4v", policy.UPLOAD_EXTENSIONS.admin.video],
    ["formation.pdf", policy.UPLOAD_EXTENSIONS.admin.pdf],
    ["voice.aac", policy.UPLOAD_EXTENSIONS.admin.audio],
    ["app.apk", policy.UPLOAD_EXTENSIONS.admin.apk],
  ];
  for (const [name, extensions] of allowed) {
    assert.equal(policy.validateUploadFile(mockFile(name), extensions), null, `${name} should be accepted`);
  }
  assert.equal(
    policy.validateUploadFile(mockFile("capture.svg"), policy.UPLOAD_EXTENSIONS.user.image),
    "Format non accepté. Formats autorisés : .jpg, .jpeg, .png, .webp, .gif.",
  );
  assert.equal(
    policy.validateUploadFile(mockFile("capture.png", 3 * 1024 * 1024 * 1024), policy.UPLOAD_EXTENSIONS.user.image),
    null,
  );
  assert.equal(policy.validateUploadFile(mockFile("empty.mp4", 0), policy.UPLOAD_EXTENSIONS.user.video), "Ce fichier est vide. Choisissez un autre fichier.");
  assert.equal(policy.fileTypeLabel(mockFile("photo.jpg", 2048, "image/jpeg")), "image/jpeg · 2 Ko");
  assert.doesNotMatch(adsBackend, /MAX_UPLOAD_MB|MAX_UPLOAD_BYTES/);
  assert.doesNotMatch(contentBackend, /MAX_UPLOAD_BYTES|Fichier trop volumineux/);
  assert.doesNotMatch(marketplaceBackend, /MAX_MARKETPLACE_VIDEO_BYTES|2 Go/);
  assert.match(adsBackend, /write_upload_stream/);
  assert.match(contentBackend, /write_upload_stream/);
  assert.match(adsBackend, /"\.jpg", "\.jpeg", "\.png", "\.webp", "\.gif"/);
  assert.match(contentBackend, /ALLOWED_DOC_EXT\s*=\s*\{"\.pdf"\}/);
  assert.match(contentBackend, /ALLOWED_APP_EXT\s*=\s*\{"\.apk"\}/);
});

test("capacity errors explain that the server storage is full", () => {
  assert.match(
    policy.uploadErrorMessage({ status: 507 }, "fallback"),
    /stockage du serveur est plein/,
  );
});

test("multipart uploads report real transfer progress and parse successful server replies", async () => {
  xhrInstances.length = 0;
  const progress = [];
  const body = { multipart: true };
  const result = transport.sendMultipartUpload(
    "/api/user/uploads",
    body,
    { Authorization: "Bearer simulated" },
    true,
    (loaded, total) => progress.push([loaded, total]),
  );
  const xhr = xhrInstances.at(-1);
  assert.equal(xhr.method, "POST");
  assert.equal(xhr.url, "/api/user/uploads");
  assert.equal(xhr.body, body);
  assert.equal(xhr.withCredentials, true);
  assert.equal(xhr.headers.Authorization, "Bearer simulated");
  xhr.emitProgress(25, 100);
  xhr.emitProgress(100, 100);
  xhr.respond(201, { url: "/api/uploads/mock.jpg", size: 100 });
  assert.deepEqual(progress, [[25, 100], [100, 100]]);
  assert.equal(JSON.stringify(await result), JSON.stringify({ url: "/api/uploads/mock.jpg", size: 100 }));
});

test("multipart validation errors and network loss are surfaced to retryable callers", async () => {
  xhrInstances.length = 0;
  const rejected = transport.sendMultipartUpload("/api/user/uploads", {}, {}, false, () => {});
  xhrInstances.at(-1).respond(415, { detail: "Format non autorisé." });
  await assert.rejects(rejected, (error) => error.status === 415 && error.detail === "Format non autorisé.");

  const interrupted = transport.sendMultipartUpload("/api/user/uploads", {}, {}, false, () => {});
  xhrInstances.at(-1).fail();
  await assert.rejects(interrupted, /Connexion interrompue/);
});

test("all requested screens expose shared file feedback and retain their upload routes", () => {
  const api = read("src/api.ts");
  const media = read("src/components/MediaUploader.tsx");
  const marketplace = read("app/(app)/marketplace-create.tsx");
  const ads = read("app/(app)/ad-create.tsx");
  const proof = read("app/(app)/tasks-more.tsx");

  for (const source of [media, marketplace, ads, proof]) {
    assert.match(source, /<FileUploadStatus/);
    assert.match(source, /uploadErrorMessage/);
    assert.match(source, /validateUploadFile/);
  }
  assert.match(api, /onProgress\?: \(loaded: number, total: number\) => void/);
  assert.match(api, /sendMultipartUpload<T>/);
  assert.match(media, /\/admin\/uploads\/sessions\/\$\{session\.id\}\/chunks\/\$\{index\}/);
  assert.match(media, /\/admin\/uploads\/sessions\/\$\{session\.id\}\/complete/);
  assert.match(marketplace, /\/marketplace\/uploads\/sessions\/\$\{session\.id\}\/chunks\/\$\{index\}/);
  assert.match(marketplace, /\/marketplace\/uploads\/sessions\/\$\{session\.id\}\/complete/);
  assert.match(marketplace, /retryVideoFiles/);
  assert.match(proof, /onRetry=\{proofCanRetry \? \(\) => void handleFile\(proofFile\)/);
  assert.match(ads, /onRetry=\{coverUpload\.canRetry \? \(\) => void uploadFile\(coverUpload\.file, "cover"\)/);
});
