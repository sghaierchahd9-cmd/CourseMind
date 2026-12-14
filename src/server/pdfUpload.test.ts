import assert from "node:assert/strict";
import test from "node:test";
import { createPdfUploadTarget, hasPdfSignature } from "./pdfUpload.js";

test("uploaded PDF names are sanitized and collision-resistant", () => {
  const first = createPdfUploadTarget("C:\\coursemind\\data", "reseaux_ip", "..\\Cours réseaux.pdf");
  const second = createPdfUploadTarget("C:\\coursemind\\data", "reseaux_ip", "..\\Cours réseaux.pdf");

  assert.notEqual(first.storedName, second.storedName);
  assert.match(first.storedName, /^Cours-r.seaux-[0-9a-f-]+\.pdf$/i);
  assert.equal(first.relativePath.startsWith("../"), false);
  assert.equal(first.relativePath.startsWith("reseaux_ip/"), true);
});

test("upload targets reject traversal in the course directory", () => {
  assert.throws(
    () => createPdfUploadTarget("C:\\coursemind\\data", "..\\outside", "cours.pdf"),
    /Matière invalide/,
  );
});

test("PDF content must carry a PDF signature near the beginning", () => {
  assert.equal(hasPdfSignature(Buffer.from("%PDF-1.7\n")), true);
  assert.equal(hasPdfSignature(Buffer.from("not a PDF")), false);
});
