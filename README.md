# Software-Design-Group-18

## Development Staff Logins

When the backend runs locally (any `NODE_ENV` other than `production`), it creates these demo staff accounts on startup if they do not already exist. Log in at `http://localhost:5173/staff-login`.

Admin:
- Email: admin@queuesmart.test
- Password: AdminTest123!

Employee:
- Email: employee@queuesmart.test
- Password: EmployeeTest123!

These are development/demo credentials only. They are never created when `NODE_ENV=production`.

Passwords are stored as bcrypt hashes. Starting the backend again reuses the existing accounts and does not reset their passwords. To use different logins, set `DEV_ADMIN_EMAIL`, `DEV_ADMIN_PASSWORD`, `DEV_EMPLOYEE_EMAIL`, `DEV_EMPLOYEE_PASSWORD` and `DEV_EMPLOYEE_ID` (default `1`) before starting the backend.

## Demo Student Data (optional, development only)

The backend does **not** create demo students automatically. To fill your local database with 5 demo students and realistic queue activity for a demo, run the seed script from the `backend` folder (PowerShell):

```powershell
cd backend
npm start            # run once so the database and staff logins exist, then stop it (Ctrl+C)
npm run seed:demo    # creates the demo students and their activity
npm start            # start again so the live queue is loaded
```

Student logins (log in at `http://localhost:5173/login`), all with password `StudentTest123!`:

| Student | Email |
|---|---|
| Maya Johnson | maya@queuesmart.test |
| Daniel Williams | daniel@queuesmart.test |
| Sophia Brown | sophia@queuesmart.test |
| Ethan Davis | ethan@queuesmart.test |
| Olivia Wilson | olivia@queuesmart.test |

The seed adds 11 queue visits over the last 6 days (5 served, 2 left, 1 removed, 3 still waiting: Olivia and Sophia in FAFSA, Daniel in Scholarships) and 2 issue reports. Five of the visits are from earlier today.

- Running `npm run seed:demo` again does nothing if the demo activity already exists. It never deletes or changes other users.
- `npm run seed:demo:refresh` rebuilds **only the 5 demo students'** activity with dates relative to now (run it on the day of a demo so "Today" has data). Stop the backend first.
- It refuses to run when `NODE_ENV=production`.
- It uses the same database as the backend (`backend/data/queuesmart.db`, or `DB_PATH`). The database file is git-ignored; do not commit it.
