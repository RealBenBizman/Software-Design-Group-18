// Opt-in demo data for local development and class demos.
//
//   npm run seed:demo            create the 5 demo students and their activity
//   npm run seed:demo:refresh    rebuild only the demo students' activity so
//                                the dates are relative to today
//
// Uses the same SQLite file as the backend (DB_PATH or data/queuesmart.db).
// Stop the backend first, or restart it afterwards, so it loads the queue.
import "dotenv/config";
import db from "../src/data/database.js";
import { seedDemoData, DEMO_STUDENTS, DEMO_PASSWORD } from "../src/data/demoSeed.js";

const refresh = process.argv.includes("--refresh");

try {
    const result = await seedDemoData({ refresh });

    console.log(`Database: ${db.name}`);
    console.log(`Demo students: ${result.studentsCreated} created, ${result.studentsExisting} already existed`);

    if (result.activity === "skipped") {
        console.log("Demo activity already exists, nothing added. Use `npm run seed:demo:refresh` to rebuild it with today's dates.");
    } else {
        console.log(`Demo activity ${result.activity}: ${result.visits} queue visits, ${result.issueReports} issue reports`);
    }

    const counts = db.prepare(`
        SELECT outcome, COUNT(*) AS total FROM QueueHistory GROUP BY outcome ORDER BY outcome
    `).all();
    console.log("All queue visits in this database:", counts.map((row) => `${row.outcome} ${row.total}`).join(", ") || "none");

    console.log(`\nStudent logins (password ${DEMO_PASSWORD}):`);
    for (const student of DEMO_STUDENTS) {
        console.log(`  ${student.firstName} ${student.lastName.padEnd(9)} ${student.email}`);
    }
    console.log("\nRestart the backend if it is running so it loads the live queue.");
} catch (error) {
    console.error(`Demo seed failed: ${error.message}`);
    process.exitCode = 1;
}
