import fs from 'node:fs';
import path from 'node:path';
import forge from 'node-forge';
import { certDir } from './paths.js';

function positiveSerial(): string {
  let hex = forge.util.bytesToHex(forge.random.getBytesSync(16));
  if (parseInt(hex[0], 16) >= 8) hex = `0${hex}`;
  return hex;
}

function isIp(value: string): boolean {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(value)) {
    return value.split('.').every((part) => Number(part) <= 255);
  }
  return value.includes(':');
}

function writeDer(cert: forge.pki.Certificate, file: string): void {
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
  fs.writeFileSync(file, Buffer.from(der, 'binary'));
}

function createCa(): { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey } {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = positiveSerial();
  cert.validity.notBefore = new Date(Date.now() - 5 * 60 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000);
  const attrs = [
    { name: 'commonName', value: 'Acme Local CA' },
    { name: 'organizationName', value: 'Acme Shower Doors' },
  ];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { cert, key: keys.privateKey };
}

function issueServer(
  caCert: forge.pki.Certificate,
  caKey: forge.pki.rsa.PrivateKey,
  lanHost: string,
): { cert: forge.pki.Certificate; key: forge.pki.rsa.PrivateKey } {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = positiveSerial();
  cert.validity.notBefore = new Date(Date.now() - 5 * 60 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 800 * 24 * 60 * 60 * 1000);
  const cn = lanHost || 'acme.local';
  cert.setSubject([{ name: 'commonName', value: cn }, { name: 'organizationName', value: 'Acme Shower Doors' }]);
  cert.setIssuer(caCert.subject.attributes);
  const altNames: { type: number; value?: string; ip?: string }[] = [
    { type: 2, value: 'localhost' },
    { type: 2, value: 'acme.local' },
    { type: 7, ip: '127.0.0.1' },
  ];
  if (lanHost && lanHost !== '127.0.0.1' && lanHost !== '::1' && lanHost !== 'localhost') {
    if (isIp(lanHost)) altNames.push({ type: 7, ip: lanHost });
    else altNames.push({ type: 2, value: lanHost });
  }
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames },
  ]);
  cert.sign(caKey, forge.md.sha256.create());
  return { cert, key: keys.privateKey };
}

export function ensureCerts(): void {
  fs.mkdirSync(certDir, { recursive: true });
  const lanHost = (process.env.LAN_HOST || '').trim();
  const rootCrt = path.join(certDir, 'root.crt');
  const rootKey = path.join(certDir, 'root.key');
  const rootCer = path.join(certDir, 'root.cer');
  const certPem = path.join(certDir, 'cert.pem');
  const keyPem = path.join(certDir, 'key.pem');
  const hostFile = path.join(certDir, 'lan-host.txt');

  let caCert: forge.pki.Certificate;
  let caKey: forge.pki.rsa.PrivateKey;
  if (fs.existsSync(rootCrt) && fs.existsSync(rootKey)) {
    caCert = forge.pki.certificateFromPem(fs.readFileSync(rootCrt, 'utf8'));
    caKey = forge.pki.privateKeyFromPem(fs.readFileSync(rootKey, 'utf8'));
  } else {
    const created = createCa();
    caCert = created.cert;
    caKey = created.key;
    fs.writeFileSync(rootCrt, forge.pki.certificateToPem(caCert));
    fs.writeFileSync(rootKey, forge.pki.privateKeyToPem(caKey));
    writeDer(caCert, rootCer);
    console.log('Created a local certificate authority in data/certs.');
  }
  if (!fs.existsSync(rootCer)) writeDer(caCert, rootCer);

  const recorded = fs.existsSync(hostFile) ? fs.readFileSync(hostFile, 'utf8').trim() : '';
  const haveServer = fs.existsSync(certPem) && fs.existsSync(keyPem);
  if (!haveServer || recorded !== lanHost) {
    const issued = issueServer(caCert, caKey, lanHost);
    fs.writeFileSync(certPem, forge.pki.certificateToPem(issued.cert));
    fs.writeFileSync(keyPem, forge.pki.privateKeyToPem(issued.key));
    fs.writeFileSync(hostFile, lanHost);
    if (lanHost) console.log(`HTTPS certificate includes ${lanHost}.`);
    else console.log('HTTPS certificate is ready for localhost. Set LAN_HOST and restart before using a phone camera.');
  }

  fs.chmodSync(certDir, 0o755);
  for (const file of [rootCrt, rootCer, certPem, hostFile]) {
    if (fs.existsSync(file)) fs.chmodSync(file, 0o644);
  }
  for (const file of [rootKey, keyPem]) {
    if (fs.existsSync(file)) fs.chmodSync(file, 0o600);
  }
}
