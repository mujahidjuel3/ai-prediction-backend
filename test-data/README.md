# IST CSE test student CSV

File: `ist-cse-10-students.csv`

Institution context: **IST — Institute of Science and Technology**.  
Department: **CSE — Computer Science and Engineering** (`department_code=CSE`).

## Headers (exact)

These match the Admin **Reports → Student directory** export and the student roster import API:

| Column | Required | Notes |
|--------|----------|--------|
| `student_number` | yes | Unique institutional ID (2–64 chars) |
| `name` | yes | Full name (2–160 chars) |
| `email` | no (column required; cells may be empty) | Optional profile email; fictional `@ist.edu.bd` addresses in this file |
| `department_code` | yes | Must already exist in the database (this file uses `CSE`) |
| `enrollment_year` | yes | Integer 1900–2200 |
| `status` | yes | `ACTIVE` or `INACTIVE` |

## Prerequisites

1. An **ACTIVE** Admin session in `https://admin.academicsentinel.live` (or local Admin).
2. A department with code **`CSE`** already created under Departments.
3. Deployed API that includes `POST /api/v1/imports/students/preview` and `POST /api/v1/imports/students/:id/commit`.

## Upload steps (Admin panel)

1. Open **Students**.
2. Under **Student CSV import**, choose `ist-cse-10-students.csv`.
3. Click **Validate preview** and confirm all 10 rows are valid.
4. Click **Commit 10 valid students**.
5. Refresh the Students table — all 10 profiles should appear (profile-only; no login passwords).

Import never creates login accounts and never enables automated ML risk-alert email.
