# Database data + uploaded images

`gaming-cafe-data.sql` holds the cafe data (stations, games, menu, prices, bookings, staff, branding).
It also holds the image paths for the logo and station photos. The image files themselves are in
`backend/api/storage/tenants/` inside each project folder.

If you skip this import, the logo and station photos will not show after deploy.

## Steps (run from `gaming-cafe-customer/gaming-cafe-customer`)

1. Create the tables (empty database):

   ```
   pnpm db:generate
   pnpm db:deploy
   ```

   Do **not** run `pnpm db:seed`. The seed creates a new cafe with a new id, and the image paths in
   the dump would no longer match. If you already ran it, drop and recreate the database, then repeat step 1.

2. Import the data:

   ```
   mysql -u <db_user> -p <db_name> < ../../database/gaming-cafe-data.sql
   ```

   MariaDB in Docker:

   ```
   docker exec -i <mariadb-container> mariadb -u <db_user> -p<db_password> <db_name> < ../../database/gaming-cafe-data.sql
   ```

3. Images:
   - Running the API with `pnpm` (no Docker): nothing to do. The files are already in
     `backend/api/storage/` after `git pull`.
   - Running with `docker compose`: the API reads `/data/storage` (the `uploads` volume), not the repo
     folder. Copy the files once:

     ```
     docker cp backend/api/storage/tenants <api-container>:/data/storage/
     ```

4. Check: open `https://<your-host>/api/files/tenants/cmwnovioy0006e0fioohfaj0h/branding/2026/11/3e9b3db6a0d95893f4b8-500.webp`.
   It should show the GOG logo. A `File not found` response means step 3 was missed.

5. Admin sign-in is username + password (no WhatsApp code). The dump carries the owner's username and
   password hash from the machine it was made on. On a live server, set a new strong owner password
   straight after importing (run in `backend/api`):

   ```
   pnpm staff:password --cafe demo-cafe --username <owner-username> --password "<a long passphrase>"
   ```

   Use `pnpm staff:password --cafe demo-cafe --list` to see staff and whether each has a password.

## Same secrets

Use the same `APP_ENCRYPTION_KEY` and `HASH_PEPPER` in `backend/api/.env` as the person who made this
dump. Cafe payment and WhatsApp keys in the data are encrypted with them. Ask for them privately;
never commit `.env`.
