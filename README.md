# Acme Shower Doors WMS

A warehouse desk for shower-door parts: who may touch stock, which bin it sits in, and a record of every receive, pick, pack, and return.

MoSweet needed that for a real warehouse. Orders and replacement hardware were moving faster than a spreadsheet could track, and there was no reliable answer to who moved a part, or whether it was still on the shelf. Sam designed this system and deployed it for his company. Staff use it in production. This folder is a sanitized copy you can run yourself. The name on the screen is **Acme Shower Doors**. Every part, price, customer, and address in the seed data is fictional.

## What you can do

- **Roles and permissions.** The first account is the owner. Everyone else starts from a job — manager, warehouse staff, or read-only — and each switch can be turned to no access, view, or edit: parts, locations, stock on hand, adjustments, moves, receiving, picking and shipping, reports, low stock, labels, backups, company settings, team accounts, and finance. A person can only hand out access they already hold. They see the people they created, not the whole company. Groups add access on top of a job.
- **Sign-in.** Sessions, a CSRF check on changes, and a short lockout after repeated failures. A password of `changeme` is rejected as a lasting password, so a shared starter password cannot stay in use. API keys carry the same permissions as the person who created them.
- **Parts.** Part number, name, description, category, photo, barcode, unit, reorder point, and reorder quantity. Import and export CSV.
- **Locations.** Warehouse, aisle, shelf, and bin. Print a barcode label for a bin or a part. A USB or Bluetooth scanner types into the search box. The phone camera works on the optional local HTTPS address.
- **Stock.** Add, remove, and move quantity. Stock on hand, stock age, and a ledger of every change: who, when, part, quantity, from, to, and why. Low-stock rows show up on Home and in Messages.
- **Receiving.** Open a receipt, enter the part and how many cartons, then scan the part into a bin.
- **Pick, pack, and ship.** Create an order, which reserves the quantity. Scan to pick, scan to pack, print the pick list or packing slip, type a tracking number, and ship. Nothing in this copy calls a carrier.
- **Returns.** Record the parcel and either put the part back in a bin or scrap it. Return labels are a separate list.
- **Shipping desk.** Save addresses and type a rate table (carrier, weight, price). The app compares those rates. It does not buy a live label.
- **Finance.** A simple currency account, a storage charge you post for the day, and a top-up or withdrawal that waits until someone approves it.
- **Team tools.** Activity log, company name and logo, downloads built on this computer, and a short HTTP API.

## HTTP API

Create a key under Admin → API keys. Send it as `Authorization: Bearer acme_...`. The notes at `/api/v1/docs` list the reads:

- `GET /api/v1/products`
- `GET /api/v1/inventory`
- `GET /api/v1/orders`

The key cannot do more than the person who owns it.

## Tech stack

| Piece | Choice |
| --- | --- |
| Server | Node.js 22, TypeScript, Express |
| Database | PostgreSQL 16 |
| Browser | TypeScript, bundled with esbuild into one file. No CDN at runtime |
| Barcodes | bwip-js for labels, ZXing for the camera |
| Passwords | bcrypt |
| Uploads | Multer |
| Local HTTPS | A certificate this app generates, served by Caddy when you turn that profile on |
| Run | Docker Compose |

Fonts, scripts, and the three Home photos ship inside the image. Daily use does not need the internet. Photo credits are in [docs/CREDITS.md](docs/CREDITS.md).

## Architecture

```mermaid
flowchart LR
  subgraph lan [Warehouse network]
    Desk[Desktop browser]
    Phone[Phone browser]
  end
  subgraph compose [docker compose]
    Caddy[Caddy optional HTTPS]
    App[Node.js app API and UI]
    DB[(PostgreSQL 16)]
    Files[Uploads and local certs]
  end
  Desk -->|"http :8080"| App
  Phone -->|"https :8443"| Caddy
  Caddy --> App
  App --> DB
  App --> Files
```

The browser talks only to this app. PostgreSQL is not published on the host. The database password is created on first start and stored under `data/secrets/`, which git ignores.

## Run it

You need Docker. From this folder:

```bash
docker compose up --build
```

Open [http://localhost:8080](http://localhost:8080).

| | |
| --- | --- |
| Username | `admin` |
| Password | `Showcase1!` |

The first start loads fictional shower-door parts, bins, stock history, one receipt (`IN-DEMO`), and one order (`SO-DEMO`, ship-to Jordan Hale at 100 Demo Lane). Try `AC-GUIDE-100` in the search box.

Stop it with `docker compose stop`. Your demo database stays in `data/`. `docker compose down` stops the containers and does not delete `data/`.

To start empty, copy `.env.example` to `.env` before the first start and set `SEED_DEMO=false` and `SEED_OPS=false`.

If port 8080 is taken, set `APP_PORT=8081` in `.env` and open that port instead.

The demo password is public. Change `ADMIN_PASSWORD` in `.env` before the first start if this port is reachable by anyone else. A password of `changeme` still forces a new password on first sign-in.

Phone cameras need HTTPS. Set `LAN_HOST` in `.env` to this computer's address on the local network, then:

```bash
docker compose --profile https up -d
```

Install `data/certs/root.cer` on the phone and open `https://LAN_HOST:8443`. A USB scanner does not need that.

## Screenshots

Taken from this demo, after `docker compose up`, signed in as `admin`.

![Sign in](docs/screenshots/01-sign-in.png)

![Home, with the day's work and sample stock](docs/screenshots/02-home.png)

![Parts catalog](docs/screenshots/03-parts.png)

![A part, its bins, and its barcode](docs/screenshots/04-part.png)

![Receiving](docs/screenshots/05-receiving.png)

![Orders waiting to pick](docs/screenshots/06-orders.png)

![Stock on hand](docs/screenshots/07-stock.png)

![Low stock](docs/screenshots/08-low-stock.png)

![Employees and permissions](docs/screenshots/09-admin.png)

## Checks

With Node.js 22:

```bash
npm ci
npm run lint
npm run build
npm test
```

`npm test` reads the compiled files in `dist/`, so build first. The everyday way to run the app is still `docker compose up --build`.

## My role

Designed and deployed by Satya for his company. The production system is in use in a warehouse: staff sign in, receive, pick, pack, ship, and put returns away with the access an admin gave them. This public copy keeps that workflow and replaces live records with the fictional Acme Shower Doors seed.

## License

[MIT](LICENSE). Copyright 2026 Sam.
