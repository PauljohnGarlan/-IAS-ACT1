const bcrypt = require('bcrypt');
const mysql = require('mysql2');
require('dotenv').config();

const db = mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'infosec_activity'
});

const users = [
    { username: 'admin', password: 'admin123' },
    { username: 'student', password: 'password1' },
    { username: 'john_doe', password: 'johnny' }
];

async function migratePasswords() {
    console.log('Starting password migration...\n');
    
    for (const user of users) {
        const hashedPassword = await bcrypt.hash(user.password, 10);
        
        db.query('UPDATE users SET password = ? WHERE username = ?', [hashedPassword, user.username], (err, result) => {
            if (err) {
                console.error(`Error migrating ${user.username}:`, err.message);
            } else {
                console.log(`Migrated ${user.username} -> password hashed`);
            }
        });
    }
    
    setTimeout(() => {
        console.log('\nPassword migration complete!');
        process.exit();
    }, 2000);
}

migratePasswords();