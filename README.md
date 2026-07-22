# DocBook — Doctor Appointment Reservation System

A full-stack web application for managing doctor appointments with **symptom-based doctor recommendation**, **priority queuing algorithms**, and three user panels.

## Tech Stack
- **Frontend:** HTML, CSS, JavaScript
- **Backend:** Node.js, Express.js
- **Database:** MySQL
- **Authentication:** JWT (JSON Web Tokens)
- **Email:** Nodemailer with Gmail

## Features

### Core
- Patient, Doctor and Admin panels
- Real-time slot availability
- Email notifications & password reset
- Doctor ratings and reviews

### Smart Doctor Recommendation (NEW)
- Patients describe symptoms in free text
- Keyword-based symptom analyzer maps to medical specialties
- Weighted scoring ranks doctors by:
  - Specialty match (40%)
  - Patient ratings (25%)
  - Next available slot (25%)
  - Waitlist load (10%)
- Top recommendations with explanations and match scores

### Priority Queue Algorithm (ENHANCED)
- When a slot is full, patients join a priority waitlist
- **Urgent patients are served first**, then **FIFO** (first-come-first-served)
- Formula: `priority_score = (urgent ? 10000 : 0) + minutes_waiting`
- Queue position and estimated wait time shown to patients
- Doctors see live waitlist queue with priority scores
- Auto-promotion on cancellation with email notification

### Scheduling Algorithm
- Slot generation from doctor weekly availability
- Instant conflict detection (no double bookings)
- Nearest available slot finder

## Setup Instructions
1. Install Node.js and MySQL
2. Run `npm install` in the `backend` folder
3. Create `.env` file with your credentials (see below)
4. Run `mysql -u root -p < backend/database.sql`
5. Run `node seed.js` from the backend folder
6. Run `node server.js` (or `npm start`)
7. Open `http://localhost:4000`

### Environment Variables (`.env`)
```
PORT=4000
JWT_SECRET=your-secret-key
DB_HOST=localhost
DB_USER=root
DB_PASSWORD=yourpassword
DB_NAME=docbook
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your@gmail.com
SMTP_PASS=your-app-password
```

## Demo Credentials
| Role | Email | Password |
|------|-------|----------|
| Admin | admin@docbook.com | Admin@123 |
| Doctor | sarah.mitchell@docbook.com | Doctor@123 |
| Doctor | rajesh.thapa@docbook.com | Doctor@123 |

Register a new patient account to test the recommendation feature.

## API Endpoints (New)
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/doctors/recommend` | Symptom-based doctor recommendation |
| GET | `/api/symptoms/common` | List of common symptom shortcuts |
| GET | `/api/doctors/me/waitlist-queue` | Doctor's priority waitlist view |

## Project Structure
```
ap/
├── backend/
│   ├── server.js          # Express API server
│   ├── recommender.js     # Symptom analysis & doctor scoring
│   ├── scheduler.js       # Slot generation & priority queue
│   ├── database.sql       # MySQL schema
│   └── seed.js            # Demo data
└── frontend/
    ├── recommend-doctor.html  # Smart recommendation page
    ├── find-doctors.html        # Manual doctor search
    ├── patient-dashboard.html   # Appointments & queue status
    └── doctor-dashboard.html    # Waitlist queue view
```

## Developer
- Name: Raman Achhami (23), Reman Khadgi (22), Aayush Ayer (1)
- College: Nagarjuna College Of IT
- Program: BSc CSIT (7th Semester Project)
