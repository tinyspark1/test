# Pangeran Langit / Tiny

AI Agent untuk otomatisasi airdrop massal dengan arsitektur Master-Worker.

## Arsitektur

```
┌─────────────────────────────────────────────────────────────────────┐
│                        PANGERAN LANGIT                               │
├─────────────────────────────────────────────────────────────────────┤
│                                                                      │
│  VPS 2 (Master/LA)              VPS 1 (Worker/SG)                   │
│  4 vCPU, 6GB RAM                2 vCPU, 2GB RAM                     │
│  ┌────────────────┐             ┌────────────────┐                  │
│  │  worker.js     │             │  worker.js     │                  │
│  │  role=master   │             │  role=worker   │                  │
│  │                │             │                │                  │
│  │ + stale lock   │             │ + light tasks  │                  │
│  │   cleaner      │             │   (API calls)  │                  │
│  │ + browser      │             │                │                  │
│  │   capture      │             │                │                  │
│  └───────┬────────┘             └───────┬────────┘                  │
│          │                              │                            │
│          └──────────────┬───────────────┘                            │
│                         ▼                                            │
│          ┌──────────────────────────────┐                           │
│          │   Supabase (PostgreSQL)      │                           │
│          │   Region: Singapore          │                           │
│          │                              │                           │
│          │   Tables:                    │                           │
│          │   - wallets (queue + lock)   │                           │
│          │   - emails (45 akun IMAP)    │                           │
│          │   - inbox (parsed messages)  │                           │
│          │   - sessions (cookies/auth)  │                           │
│          │   - task_log (audit)         │                           │
│          │                              │                           │
│          │   RPC Functions:             │                           │
│          │   - claim_wallets()          │                           │
│          │   - release_wallet()         │                           │
│          │   - reset_stale_locks()      │                           │
│          └──────────────────────────────┘                           │
└─────────────────────────────────────────────────────────────────────┘
```

## Quick Start

### 1. Setup Database
Jalankan SQL files secara berurutan di Supabase SQL Editor:
```
sql/001_setup_tables.sql
sql/002_email_inbox.sql
sql/003_sessions_table.sql
```

### 2. Install Dependencies
```bash
cd pangeran-langit
npm install
```

### 3. Configure Environment
```bash
cp .env.example .env
nano .env
# Isi SUPABASE_URL dan SUPABASE_KEY (service_role)
```

### 4. Import Data
```bash
# Import wallets
node src/import_data.js ./data/personas.json

# Import email accounts
node src/import_emails.js ./data/emails.json
```

### 5. Capture Sessions (sekali per platform)
```bash
# Export cookies dari browser, simpan ke JSON
node src/tools/session_capture.js galxe --file ./sessions/galxe.json
```

### 6. Run Workers
```bash
# Di VPS 2 (Master/LA):
NODE_ROLE=master NODE_ID=master-la-01 npm run master

# Di VPS 1 (Worker/SG):
NODE_ROLE=worker NODE_ID=worker-sg-01 npm run worker
```

## Project Structure

```
pangeran-langit/
├── .env.example            # Template environment variables
├── package.json
├── README.md
├── sql/
│   ├── 001_setup_tables.sql    # Wallets + queue RPC
│   ├── 002_email_inbox.sql     # Email inbox table
│   └── 003_sessions_table.sql  # Session persistence
├── data/                       # Data files (git-ignored)
│   ├── personas.json
│   └── emails.json
├── sessions/                   # Session capture files (git-ignored)
└── src/
    ├── worker.js               # Main entry (Master & Worker)
    ├── import_data.js          # Wallet import script
    ├── import_emails.js        # Email account import
    ├── email_sync.js           # IMAP sync module
    ├── lib/
    │   ├── supabase.js         # DB client singleton
    │   └── logger.js           # Pino logger
    ├── queue/
    │   └── wallet_queue.js     # Queue operations (claim/release)
    └── tools/
        ├── api_client.js       # HTTP client (rate limit + retry)
        ├── session_manager.js  # Cookie/header persistence
        ├── session_capture.js  # Session extraction CLI
        └── platform_adapters.js # Per-platform API adapters
```

## Anti Race Condition

Menggunakan PostgreSQL `FOR UPDATE SKIP LOCKED`:
- Dua VPS memanggil `claim_wallets()` bersamaan
- PostgreSQL mengunci baris yang sedang di-SELECT
- VPS kedua otomatis SKIP baris yang sudah dikunci
- Zero collision, zero waiting

## Resource Efficiency

| Metode | RAM Usage | Keterangan |
|--------|-----------|------------|
| Headless Browser | ~500MB/tab | Berat, sering crash |
| API-Based Tools | ~5MB/request | Ringan, stable |

Session capture dilakukan SEKALI via browser (di VPS Master),
lalu semua operasi selanjutnya via direct HTTP request.
