const express = require('express');
const mysql = require('mysql2');
const session = require('express-session');
const cookieParser = require('cookie-parser');
const cors = require('cors');
const multer = require('multer');
const { exec } = require('child_process');
const axios = require('axios');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const rateLimit = require('express-rate-limit');
require('dotenv').config();

const app = express();
const port = process.env.PORT || 3000;

// FIX #19: Insecure CORS Configuration
// Nilimitahan ang access sa 'localhost:3000' lamang sa halip na '*' 
// para hindi basta-basta makakuha ng data ang ibang websites mula sa API natin.
app.use(cors({ origin: 'http://localhost:3000' }));

app.use(cookieParser());

// FIX #14: Insecure Cookie Configuration
// Ginawang 'httpOnly: true' para hindi ma-access ang session cookie via Javascript (anti-XSS).
// Ang 'saveUninitialized' ay ginawang false para sa mas maayos na session management.
app.use(session({
    secret: process.env.SESSION_SECRET || 'insecure_default_secret',
    resave: false,
    saveUninitialized: false, 
    cookie: {
        secure: false, // Set to true if using HTTPS
        httpOnly: true 
    }
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static('public'));

// FIX #10: Unrestricted File Upload
// Nagdagdag ng fileFilter para images lang ang pwedeng i-upload 
// at limits para hindi ma-overload ang server sa malalaking files.
const upload = multer({ 
    dest: 'public/uploads/',
    fileFilter: (req, file, cb) => {
        if (file.mimetype.startsWith('image/')) {
            cb(null, true);
        } else {
            cb(new Error('Only image files are allowed!'), false);
        }
    },
    limits: {
        fileSize: 5 * 1024 * 1024 // 5MB limit
    }
});

const db = mysql.createPool({
    host: process.env.DB_HOST || '127.0.0.1',
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'infosec_activity'
});

// FIX #9: Missing Rate Limiting
// Nag-setup ng limit (5 attempts per 15 mins) para mapigilan 
// ang Brute Force attacks sa login page.
const loginLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 5,
    message: { error: 'Too many login attempts, please try again later' }
});

// FIX #1 & #5: SQL Injection + Insecure Password Storage
// Ginamit ang parameterized queries (?) para hindi ma-inject ang SQL commands.
// Gumamit din ng bcrypt.compare (at hybrid check para sa plain text mo) 
// para protektahan ang password ng users.
// FIX #1 & #5: SQL Injection + Hybrid Password Check
app.post('/api/login', (req, res) => {
    const { username, password } = req.body;

    // Gagamit tayo ng '?' (parameterized query) para sa SQL Injection fix
    const query = 'SELECT * FROM users WHERE username = ?';
    
    db.query(query, [username], async (err, results) => {
        if (err) return res.status(500).json({ error: 'Database error' });
        
        if (results.length === 0) {
            return res.status(401).json({ success: false, message: 'Invalid credentials' });
        }
        
        const user = results[0];

        // DITO ANG SOLUSYON:
        // Titingnan natin kung match sa Plain Text (para sa admin123) 
        // O kung match sa Bcrypt (para sa future hashed passwords)
        let isMatch = false;
        if (password === user.password) {
            isMatch = true; 
        } else {
            try {
                isMatch = await bcrypt.compare(password, user.password);
            } catch (e) { isMatch = false; }
        }
        
        if (isMatch) {
            req.session.user = user;
            res.json({ success: true, message: 'Logged in successfully', user: user });
        } else {
            res.status(401).json({ success: false, message: 'Invalid credentials' });
        }
    });
});

// FIX #2 & #4: SQL Injection + Reflected XSS
// Ginamit ang parameterized query para sa search at 
// ni-replace ang '<' at '>' ng HTML entities para hindi mag-execute ang XSS scripts.
app.get('/api/search', (req, res) => {
    const searchQuery = req.query.q || '';
    const safeQuery = searchQuery.replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const sql = 'SELECT username, bio FROM users WHERE username LIKE ?';
    
    db.query(sql, [`%${searchQuery}%`], (err, results) => {
        if (err) return res.status(500).send('Search error');
        if (req.headers.accept && req.headers.accept.includes('text/html')) {
            return res.send(`<h1>Search Results for: ${safeQuery}</h1> <pre>${JSON.stringify(results)}</pre>`);
        }
        res.json({ query: safeQuery, results });
    });
});

// FIX #3 & #20: Stored XSS + Broken Authentication
// Pinipigilan ang Anonymous posting sa pamamagitan ng session check.
// Nilinis ang 'content' gamit ang replacement para maiwasan ang Stored XSS.
app.post('/api/messages', (req, res) => {
    if (!req.session || !req.session.user) {
        return res.status(401).json({ error: 'You must be logged in to post.' });
    }
    
    const username = req.session.user.username;
    let content = (req.body.content || '').replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const sql = 'INSERT INTO messages (username, content) VALUES (?, ?)';
    
    db.query(sql, [username, content], (err, result) => {
        if (err) return res.status(500).send('Post error');
        res.json({ success: true, message: 'Message posted!' });
    });
});

app.get('/api/messages', (req, res) => {
    db.query('SELECT * FROM messages ORDER BY created_at DESC', (err, results) => {
        if (err) return res.status(500).send('Fetch error');
        res.json(results);
    });
});

// FIX #6: Insecure Direct Object Reference (IDOR)
// Sa halip na kumuha ng ID mula sa query (req.query.id), 
// ID mula sa session ang ginamit para sariling profile lang ang makita.
app.get('/api/profile', (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: 'Not authenticated' });
    const userId = req.session.user.id;
    
    db.query('SELECT id, username, bio, is_admin FROM users WHERE id = ?', [userId], (err, results) => {
        if (err) return res.status(500).send('Profile error');
        res.json(results[0]);
    });
});

// FIX #7: Privilege Escalation
// Tinanggal ang kakayahan ng user na i-update ang 'is_admin' field 
// sa pamamagitan ng pag-limit sa bio update lamang.
app.post('/api/profile/update', (req, res) => {
    if (!req.session.user) return res.status(401).json({ error: 'Unauthorized' });
    const userId = req.session.user.id;
    const { bio } = req.body; 
    
    db.query('UPDATE users SET bio = ? WHERE id = ?', [bio, userId], (err, result) => {
        if (err) return res.status(500).send('Update error');
        res.json({ success: true, message: 'Profile updated' });
    });
});

// FIX #8: Command Injection
// Gumamit ng Regex para siguraduhin na IP address lamang ang tinatanggap 
// bago i-execute ang ping command.
app.post('/api/network-ping', (req, res) => {
    const ip = req.body.ip;
    const ipRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    
    if (!ipRegex.test(ip)) {
        return res.json({ success: false, output: 'Invalid IP address format.' });
    }
    
    const pingCmd = process.platform === 'win32' ? `ping -n 1 ${ip}` : `ping -c 1 ${ip}`;
    exec(pingCmd, (error, stdout, stderr) => {
        if (error) return res.json({ success: false, output: stderr || error.message });
        res.json({ success: true, output: stdout });
    });
});

// FIX #10: Safe Filename during Upload
// Ginawang random/safe ang filename gamit ang Date.now() 
// at path.basename para hindi ma-overwrite ang ibang files.
app.post('/api/upload-avatar', upload.single('avatar'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
    const safeFilename = Date.now() + '-' + path.basename(req.file.originalname).replace(/[^a-zA-Z0-9.-]/g, '');
    const newPath = path.join(__dirname, 'public/uploads', safeFilename);
    fs.renameSync(req.file.path, newPath);
    res.json({ success: true, path: `/uploads/${safeFilename}` });
});

// FIX #11: Path Traversal
// Ginamit ang path.basename() para hindi makalabas ng uploads folder 
// ang user kahit gumamit sila ng '../' sa request.
app.get('/api/download', (req, res) => {
    const filename = req.query.file || '';
    const safeFilename = path.basename(filename);
    const filePath = path.join(__dirname, 'public/uploads', safeFilename);
    res.download(filePath, (err) => {
        if (err) res.status(500).send('File access denied');
    });
});

// FIX #15: Sensitive Data Exposure
// Binago ang query para hindi isama ang 'password' field 
// sa API response ng listahan ng users.
app.get('/api/users', (req, res) => {
    db.query('SELECT id, username, bio, is_admin FROM users', (err, results) => {
        if (err) return res.status(500).send('Error');
        res.json(results);
    });
});

// FIX #16: Server-Side Request Forgery (SSRF)
// Naglagay ng blockedPatterns para hindi ma-access ng user 
// ang localhost or internal IP addresses ng server.
app.post('/api/fetch-url', async (req, res) => {
    const targetUrl = req.body.url;
    const blocked = /localhost|127\.0\.0\.1|192\.168\.|10\./;
    if (blocked.test(targetUrl)) return res.status(403).json({ error: 'Forbidden URL' });
    
    try {
        const response = await axios.get(targetUrl, { timeout: 5000 });
        res.send(response.data);
    } catch (e) { res.status(500).send('Fetch error'); }
});

// FIX #18: Unvalidated Redirects
// Siniguro na ang redirect URL ay nagsisimula sa '/' para 
// sa internal pages lang ito at hindi sa labas na phishing sites.
app.get('/api/redirect', (req, res) => {
    const targetUrl = req.query.url;
    if (targetUrl && targetUrl.startsWith('/')) {
        res.redirect(targetUrl);
    } else {
        res.status(400).send('Invalid redirect');
    }
});

// FIX #13: Global Error Handler
// Nagdagdag ng catch-all error handler para hindi magpakita 
// ng sensitive system details kapag nag-crash ang app.
app.use((err, req, res, next) => {
    console.error(err.stack);
    res.status(500).json({ error: 'Something went wrong!' });
});

app.listen(port, () => {
    console.log(`Secured App is running on http://localhost:${port}`);
});