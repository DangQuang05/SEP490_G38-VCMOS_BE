# VCMOS Backend

The backend system for **VCMOS**, a Veterinary Clinic Management & Operations System.

The system supports the full operating workflow of a veterinary clinic across **5 roles**:
- **`PetOwner`**: Manages pet profiles, books medical or spa appointments online, views the Unified Pet Timeline, consults the AI pet health assistant, and shares posts in the community.
- **`Receptionist`**: Receives online bookings and walk-in customers, handles check-in, assigns cages and adds patients to the queue, creates consolidated invoices, collects payments by cash / PayOS, and exports PDF invoices.
- **`Veterinarian`**: Takes cases from the queue, performs clinical examinations, writes SOAP medical records, prescribes medication, requests paraclinical sub-tasks, and manages inpatient treatment and daily logs.
- **`Groomer`**: Takes grooming cases, records grooming notes, and uploads before/after photos.
- **`Admin`**: Manages staff and user accounts, service and medicine/product catalogs, cages and staff unavailability schedules, moderates the community, and views revenue and operations dashboards.

---

## 1. Tech Stack

| Category | Libraries / Tools |
| :--- | :--- |
| **Runtime** | **Node.js** (`CommonJS`) |
| **Framework** | **Express 5** |
| **Database** | **MongoDB** |
| **Object Data Modeling** | **Mongoose 9** |
| **Authentication** | **`jsonwebtoken` (JWT)** |
| **Security** | **`bcryptjs`** |
| **File Upload** | **`multer`** |
| **Image Storage** | **Cloudinary** |
| **Payment** | **PayOS** |
| **Invoicing** | **`pdfmake`** |
| **AI Assistant** | **Google Gemini API**, **Groq API** |
| **Email** | **`nodemailer`** |
| **Scheduled Jobs** | **`node-cron`** |
| **Testing** | **Jest 30**, **Supertest** |

---

## 2. Project Structure

```text
.
├── .github/              # GitHub configuration
├── api/                  # API documentation
├── node_modules/         # Installed third-party packages
├── src/                  # Main application source code
│   ├── config/           # Application configuration
│   ├── controllers/      # Request handlers that return responses
│   ├── data/             # Static data used by the application
│   ├── jobs/             # Scheduled background tasks
│   ├── middlewares/      # Steps run before controllers
│   ├── models/           # Database models and schemas
│   ├── routes/           # Maps URL endpoints to controllers
│   ├── seeds/            # Scripts for seeding sample data
│   ├── services/         # Business logic layer
│   ├── utils/            # Shared helpers and third-party integrations
│   └── validators/       # Input validation (called in controllers)
├── tests/                # Automated tests
├── .env                  # Local environment variables
├── .env.example          # Template of required environment variables
├── .gitignore            # Files and folders excluded from Git
├── package-lock.json     # Locked dependency versions
├── package.json          # Project metadata, scripts, dependencies
├── README.md             # Project overview
└── server.js             # Application entry point
```

---

## 3. Installation, Configuration & Usage

### Step 1: Install dependencies
```bash
npm install
```

### Step 2: Create the `.env` file
Copy `.env.example` to `.env` and fill in the actual values.

### Step 3: Run the project
```bash
# Start the server in development mode (restarts automatically on code changes)
npm run dev

# Start the server in normal mode (default: http://localhost:9999)
npm start

# Run all automated tests sequentially
# Requires a running local MongoDB (uses the separate vcmos_test database)
npm test

# Seed sample data
# WARNING: this DELETES ALL EXISTING DATA in the database, then inserts new data
npm run seed
```