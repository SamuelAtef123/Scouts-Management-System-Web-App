import 'dotenv/config';
import dns from 'node:dns';

// Some home routers/ISPs cannot answer the SRV/TXT DNS lookups that "mongodb+srv://" Atlas
// connection strings need ("querySrv/queryTxt ETIMEOUT"). DNS_SERVERS lets Node use public DNS instead.
if (process.env.DNS_SERVERS) {
  const servers = process.env.DNS_SERVERS.split(',').map((s) => s.trim()).filter(Boolean);
  dns.setServers(servers);
  dns.promises.setServers(servers);
}

function required(name, fallback) {
  const value = process.env[name] ?? fallback;
  if (value === undefined || value === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const isProduction = process.env.NODE_ENV === 'production';

// In production the token-signing secret must be long and random: anyone who knows it can sign in as anyone.
if (isProduction) {
  const secret = process.env.JWT_SECRET || '';
  if (secret.length < 32 || /change-?me/i.test(secret)) {
    throw new Error('JWT_SECRET must be a random string of at least 32 characters in production (see .env.example)');
  }
}

export const config = {
  isProduction,
  // Alwaysdata gives each site its own address and port (ALWAYSDATA_HTTPD_IP / _PORT); other hosts set PORT.
  port: Number(process.env.PORT || process.env.ALWAYSDATA_HTTPD_PORT) || 5000,
  host: process.env.IP || process.env.ALWAYSDATA_HTTPD_IP || undefined,
  mongoUri: required('MONGO_URI', isProduction ? undefined : 'mongodb://127.0.0.1:27017/scouts'),
  jwtSecret: required('JWT_SECRET', isProduction ? undefined : 'dev-only-secret-change-me'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  // Number of reverse proxies in front of the app (0 = none). See index.js.
  trustProxy: Number(process.env.TRUST_PROXY) || 0,
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB) || 25,
  // The password of a new member when the Database member leaves the password empty.
  defaultMemberPassword: process.env.DEFAULT_MEMBER_PASSWORD || 'scouts123',
  // Automatic emails (new events, tasks assigned, file reviews, "Forgot password?") are sent from the
  // group's Gmail through the Gmail API, with the same Google OAuth client as Google Drive. The refresh
  // token must include the "gmail.send" permission. GMAIL_REFRESH_TOKEN is only needed when the sending
  // Gmail is a different account from the Drive one. EMAIL=off turns sending off; without a token each
  // email is written to the server log instead.
  email: {
    enabled: process.env.EMAIL !== 'off',
    refreshToken: process.env.GMAIL_REFRESH_TOKEN || process.env.GOOGLE_OAUTH_REFRESH_TOKEN || '',
    // The address shown as the sender; by default the Gmail account itself.
    from: process.env.EMAIL_FROM || '',
    fromName: process.env.EMAIL_FROM_NAME || 'Light of the World Scouts',
    // The site's public address, for the links in emails (in production the same as CLIENT_ORIGIN).
    appUrl: (process.env.APP_URL || process.env.CLIENT_ORIGIN || 'http://localhost:5173').replace(/\/+$/, ''),
  },
  // Phone notifications (web push) for members who turn them on in the app. The two VAPID keys are made
  // once with `npm run push-keys` and must stay the same (new keys stop every phone's notifications).
  // Without them the app works and the "Phone notifications" switch is hidden.
  push: {
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    // A contact the push services can reach if something goes wrong: a mailto: address or the site's address.
    subject: process.env.VAPID_SUBJECT || (process.env.APP_URL || process.env.CLIENT_ORIGIN || 'http://localhost:5173').replace(/\/+$/, ''),
  },
  // Automatic backup: a dated file in Google Drive every `days`, keeping the newest `keep`.
  // On by default on the live site only, so a computer used for testing never adds or removes any.
  autoBackup: {
    enabled: process.env.AUTO_BACKUP ? process.env.AUTO_BACKUP === 'on' : isProduction,
    days: Number(process.env.AUTO_BACKUP_DAYS) || 30,
    keep: Math.max(1, Number(process.env.AUTO_BACKUP_KEEP) || 3),
  },
  drive: {
    rootFolderId: process.env.GOOGLE_DRIVE_FOLDER_ID || '',
    // Where uploads wait until they are reviewed. Optional: by default a private folder in the Google
    // account's own Drive (OAuth), or a "_Waiting for review" folder inside the root folder (service account).
    reviewFolderId: process.env.GOOGLE_DRIVE_REVIEW_FOLDER_ID || '',
    // Where `npm run backup` saves database backups. Optional, chosen like the review folder above.
    backupFolderId: process.env.GOOGLE_DRIVE_BACKUP_FOLDER_ID || '',
    // Where Preparation Meeting notes files go. Optional: by default a private "Scouts - preparation
    // meeting notes" folder in the Google account's own Drive (OAuth); people open them through the app.
    notesFolderId: process.env.GOOGLE_DRIVE_NOTES_FOLDER_ID || '',
    // Option A: OAuth client + refresh token of a normal Google account (files count against that account).
    oauthClientId: process.env.GOOGLE_OAUTH_CLIENT_ID || '',
    oauthClientSecret: process.env.GOOGLE_OAUTH_CLIENT_SECRET || '',
    oauthRefreshToken: process.env.GOOGLE_OAUTH_REFRESH_TOKEN || '',
    // Option B: service account (the root folder must be inside a Shared Drive).
    serviceAccountKeyFile: process.env.GOOGLE_SERVICE_ACCOUNT_KEY_FILE || '',
    serviceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
  },
};
