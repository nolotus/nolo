import { createHash, createPrivateKey, randomUUID, X509Certificate } from "node:crypto";
import { link, lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { SecureContextOptions } from "node:tls";

type Identity = { cert: string; key: string };

const CERT_VALIDITY_DAYS = 365;
const CERT_ROTATE_BEFORE_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

function isIdentityReusable(identity: unknown, nowMs = Date.now()): identity is Identity {
  if (!identity || typeof identity !== "object") return false;
  const { cert, key } = identity as Partial<Identity>;
  if (typeof cert !== "string" || typeof key !== "string" || key.trim().length === 0) {
    return false;
  }
  try {
    const x509 = new X509Certificate(cert);
    createPrivateKey(key);
    const validToMs = Date.parse(x509.validTo);
    if (!Number.isFinite(validToMs)) return false;
    return validToMs - nowMs > CERT_ROTATE_BEFORE_EXPIRY_MS;
  } catch {
    return false;
  }
}

async function generateLocalBrokerIdentity(): Promise<Identity> {
  const { generate } = await import("selfsigned");
  const notBeforeDate = new Date();
  const notAfterDate = new Date(notBeforeDate.getTime() + CERT_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  const certificate = await generate([{ name: "commonName", value: "localhost" }], {
    keyType: "ec",
    curve: "P-384",
    algorithm: "sha384",
    notBeforeDate,
    notAfterDate,
  });
  return { cert: certificate.cert, key: certificate.private };
}

export async function loadCliAuthorityBrokerTls(metadataPath: string): Promise<SecureContextOptions> {
  const runDirectory = dirname(metadataPath);
  await mkdir(runDirectory, { recursive: true });
  if (process.getuid) {
    const uid = process.getuid();
    for (let ancestor = await realpath(runDirectory); ; ancestor = dirname(ancestor)) {
      const stat = await lstat(ancestor);
      if ((stat.uid !== uid && stat.uid !== 0) || ((stat.mode & 0o022) && !(stat.mode & 0o1000))) {
        throw new Error("Authority broker identity path must be protected from other local users");
      }
      if (ancestor === dirname(ancestor)) break;
    }
  }
  // On Windows POSIX modes do not establish privacy. Use the OS user's
  // profile data directory (which inherits the profile ACL), even when the
  // database was relocated to a shared directory.
  const directory = process.platform === "win32"
    ? join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Nolo", "authority-identity",
      createHash("sha256").update((await realpath(runDirectory)).toLowerCase()).digest("hex"))
    : join(runDirectory, "authority-identity");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || (process.getuid && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw new Error("Authority broker identity directory must be private to the current user");
  }
  const identityPath = join(directory, "identity.json");
  async function readIdentity(): Promise<Identity> {
    const identityStat = await lstat(identityPath);
    if (!identityStat.isFile() ||
        (process.getuid && (identityStat.uid !== process.getuid() || (identityStat.mode & 0o077)))) {
      throw new Error("Authority broker identity file must be private to the current user");
    }
    return JSON.parse(await readFile(identityPath, "utf8")) as Identity;
  }
  async function readIdentityWithRetry(): Promise<Identity> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        return await readIdentity();
      } catch (error) {
        lastError = error;
        if (!(error instanceof SyntaxError) || attempt === 9) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    throw lastError;
  }
  let identity: Identity | null = null;
  let needsRotation = false;
  try {
    const existing = await readIdentityWithRetry();
    if (isIdentityReusable(existing)) {
      identity = existing;
    } else {
      needsRotation = true;
    }
  } catch (error) {
    if (error instanceof SyntaxError) {
      // Truncated/corrupt identity.json on disk (e.g. crash mid-write): atomically rotate
      // after readIdentity() has already verified ownership & 0600 permissions.
      needsRotation = true;
    } else if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
  }

  if (!identity) {
    const generated = await generateLocalBrokerIdentity();
    const temporary = join(directory, randomUUID());
    await writeFile(temporary, JSON.stringify(generated), { mode: 0o600, flag: "wx" });
    try {
      if (needsRotation) {
        await rename(temporary, identityPath);
      } else {
        try {
          await link(temporary, identityPath);
        } catch (linkError) {
          const code = (linkError as NodeJS.ErrnoException).code;
          if (
            code === "EPERM" ||
            code === "EXDEV" ||
            code === "ENOTSUP" ||
            code === "EACCES" ||
            code === "ENOSYS"
          ) {
            await writeFile(identityPath, JSON.stringify(generated), { mode: 0o600, flag: "wx" });
          } else {
            throw linkError;
          }
        }
      }
    } catch (linkError) {
      if ((linkError as NodeJS.ErrnoException).code !== "EEXIST") throw linkError;
    } finally {
      await unlink(temporary).catch(() => {});
    }
    identity = await readIdentityWithRetry();
  }
  return { ...identity, ca: identity.cert, minVersion: "TLSv1.3" };
}
