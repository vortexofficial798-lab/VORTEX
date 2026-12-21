require("dotenv").config();
const express = require("express");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const db = new Database(path.join(ROOT, "data", "vortex.db"));
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT UNIQUE NOT NULL,
 password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer',
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS products (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT NOT NULL,
 description TEXT DEFAULT '', price INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS orders (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL,
 user_id INTEGER NOT NULL, product_id INTEGER NOT NULL, amount INTEGER NOT NULL,
 status TEXT NOT NULL DEFAULT 'awaiting_payment',
 receipt_path TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 FOREIGN KEY(user_id) REFERENCES users(id), FOREIGN KEY(product_id) REFERENCES products(id)
);
CREATE TABLE IF NOT EXISTS notifications (
 id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, title TEXT NOT NULL,
 body TEXT NOT NULL, order_id INTEGER, is_read INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

const productCount = db.prepare("SELECT COUNT(*) n FROM products").get().n;
if (!productCount) {
 const insert = db.prepare("INSERT INTO products(name,category,description,price) VALUES(?,?,?,?)");
 const products = [
  ["VPN حجمی 10 گیگابایت","حجمی","اعتبار حجمی 10GB",60000],
  ["VPN حجمی 20 گیگابایت","حجمی","اعتبار حجمی 20GB",115000],
  ["VPN حجمی 30 گیگابایت","حجمی","اعتبار حجمی 30GB",140000],
  ["VPN حجمی 40 گیگابایت","حجمی","اعتبار حجمی 40GB",180000],
  ["VPN حجمی 50 گیگابایت","حجمی","اعتبار حجمی 50GB",200000],
  ["VPN حجمی 60 گیگابایت","حجمی","اعتبار حجمی 60GB",205000],
  ["VPN حجمی 70 گیگابایت","حجمی","اعتبار حجمی 70GB",215000],
  ["VPN حجمی 80 گیگابایت","حجمی","اعتبار حجمی 80GB",230000],
  ["VPN نامحدود 1 ماهه - 1 دستگاه","نامحدود","اشتراک یک ماهه، یک دستگاه",300000],
  ["VPN نامحدود 1 ماهه - 2 دستگاه","نامحدود","اشتراک یک ماهه، دو دستگاه",500000],
  ["VPN نامحدود 1 ماهه - 3 دستگاه","نامحدود","اشتراک یک ماهه، سه دستگاه",670000],
  ["VPN نامحدود 3 ماهه - 1 دستگاه","نامحدود","اشتراک سه ماهه، یک دستگاه",800000],
  ["VPN نامحدود 3 ماهه - 2 دستگاه","نامحدود","اشتراک سه ماهه، دو دستگاه",1050000]
 ];
 const tx = db.transaction(() => products.forEach(p => insert.run(...p)));
 tx();
}

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(session({
 secret: process.env.SESSION_SECRET || "replace-this-session-secret",
 resave: false, saveUninitialized: false,
 store: new SQLiteStore({ db: "sessions.db", dir: path.join(ROOT, "data") }),
 cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 7*24*60*60*1000 }
}));
app.use(express.static(path.join(ROOT, "public")));

const uploadDir = path.join(ROOT, "uploads");
fs.mkdirSync(uploadDir, { recursive: true });
const storage = multer.diskStorage({
 destination: (_, __, cb) => cb(null, uploadDir),
 filename: (_, file, cb) => cb(null, crypto.randomBytes(18).toString("hex") + path.extname(file.originalname).toLowerCase())
});
const upload = multer({ storage, limits: { fileSize: 5*1024*1024 }, fileFilter: (_, file, cb) => {
 const ok = ["image/jpeg","image/png","image/webp","application/pdf"].includes(file.mimetype);
 cb(ok ? null : new Error("فقط JPG، PNG، WEBP یا PDF مجاز است."), ok);
}});

function auth(req,res,next){ if(!req.session.user) return res.status(401).json({error:"ابتدا وارد حساب شوید."}); next(); }
function owner(req,res,next){ if(!req.session.user || req.session.user.role!=="owner") return res.status(403).json({error:"دسترسی مدیر لازم است."}); next(); }
function notify(type,title,body,orderId=null){ db.prepare("INSERT INTO notifications(type,title,body,order_id) VALUES(?,?,?,?)").run(type,title,body,orderId); }

app.post("/api/register",(req,res)=>{
 const email=String(req.body.email||"").trim().toLowerCase(), password=String(req.body.password||"");
 if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length<8) return res.status(400).json({error:"ایمیل معتبر و رمز حداقل ۸ کاراکتری وارد کنید."});
 try{
  const hash=bcrypt.hashSync(password,12);
  const info=db.prepare("INSERT INTO users(email,password_hash) VALUES(?,?)").run(email,hash);
  req.session.user={id:info.lastInsertRowid,email,role:"customer"};
  res.json({ok:true,user:req.session.user});
 }catch(e){res.status(409).json({error:"این ایمیل قبلاً ثبت شده است."});}
});
app.post("/api/login",(req,res)=>{
 const email=String(req.body.email||"").trim().toLowerCase(), password=String(req.body.password||"");
 const u=db.prepare("SELECT * FROM users WHERE email=?").get(email);
 if(!u || !bcrypt.compareSync(password,u.password_hash)) return res.status(401).json({error:"ایمیل یا رمز عبور اشتباه است."});
 req.session.user={id:u.id,email:u.email,role:u.role}; res.json({ok:true,user:req.session.user});
});
app.post("/api/logout",(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get("/api/me",(req,res)=>res.json({user:req.session.user||null}));
app.get("/api/products",(req,res)=>res.json(db.prepare("SELECT id,name,category,description,price FROM products WHERE active=1 ORDER BY id").all()));

app.post("/api/orders",auth,(req,res)=>{
 const product=db.prepare("SELECT * FROM products WHERE id=? AND active=1").get(Number(req.body.productId));
 if(!product) return res.status(404).json({error:"محصول پیدا نشد."});
 let code;
 for(let i=0;i<30;i++){code=String(1000+crypto.randomInt(9000)); if(!db.prepare("SELECT 1 FROM orders WHERE code=?").get(code)) break;}
 const info=db.prepare("INSERT INTO orders(code,user_id,product_id,amount) VALUES(?,?,?,?)").run(code,req.session.user.id,product.id,product.price);
 notify("new_order","سفارش جدید",`سفارش ${code} برای ${product.name} ثبت شد.`,info.lastInsertRowid);
 res.json({ok:true,order:{id:info.lastInsertRowid,code,amount:product.price},payment:{
  bank:process.env.PAYMENT_BANK||"اطلاعات پرداخت تنظیم نشده",
  cardholder:process.env.PAYMENT_CARDHOLDER||"",
  cardNumber:process.env.PAYMENT_CARD_NUMBER||""
 }});
});
app.post("/api/orders/:id/receipt",auth,upload.single("receipt"),(req,res)=>{
 if(!req.file) return res.status(400).json({error:"فایل رسید انتخاب نشده است."});
 const order=db.prepare("SELECT * FROM orders WHERE id=? AND user_id=?").get(Number(req.params.id),req.session.user.id);
 if(!order) return res.status(404).json({error:"سفارش پیدا نشد."});
 db.prepare("UPDATE orders SET receipt_path=?,status='receipt_submitted',updated_at=CURRENT_TIMESTAMP WHERE id=?").run(req.file.filename,order.id);
 notify("receipt","رسید پرداخت دریافت شد",`رسید سفارش ${order.code} ارسال شد.`,order.id);
 res.json({ok:true,message:"رسید ارسال شد."});
});
app.get("/api/my-orders",auth,(req,res)=>{
 res.json(db.prepare(`SELECT o.id,o.code,o.amount,o.status,o.created_at,p.name product_name
 FROM orders o JOIN products p ON p.id=o.product_id WHERE o.user_id=? ORDER BY o.id DESC`).all(req.session.user.id));
});

app.get("/api/admin/summary",owner,(req,res)=>{
 const counts=db.prepare(`SELECT
 SUM(CASE WHEN status='awaiting_payment' THEN 1 ELSE 0 END) awaiting,
 SUM(CASE WHEN status='receipt_submitted' THEN 1 ELSE 0 END) receipts,
 SUM(CASE WHEN status='approved' THEN 1 ELSE 0 END) approved,
 COUNT(*) total FROM orders`).get();
 const unread=db.prepare("SELECT COUNT(*) n FROM notifications WHERE is_read=0").get().n;
 res.json({counts,unread});
});
app.get("/api/admin/notifications",owner,(req,res)=>{
 res.json(db.prepare("SELECT * FROM notifications ORDER BY id DESC LIMIT 50").all());
});
app.post("/api/admin/notifications/read",owner,(req,res)=>{
 db.prepare("UPDATE notifications SET is_read=1").run(); res.json({ok:true});
});
app.get("/api/admin/orders",owner,(req,res)=>{
 res.json(db.prepare(`SELECT o.*,u.email,p.name product_name FROM orders o
 JOIN users u ON u.id=o.user_id JOIN products p ON p.id=o.product_id ORDER BY o.id DESC LIMIT 100`).all());
});
app.get("/api/admin/receipt/:id",owner,(req,res)=>{
 const o=db.prepare("SELECT receipt_path FROM orders WHERE id=?").get(Number(req.params.id));
 if(!o || !o.receipt_path) return res.status(404).send("رسیدی ثبت نشده است.");
 res.sendFile(path.join(uploadDir,o.receipt_path));
});
app.post("/api/admin/orders/:id/status",owner,(req,res)=>{
 const status=String(req.body.status||"");
 if(!["approved","rejected","delivered"].includes(status)) return res.status(400).json({error:"وضعیت نامعتبر است."});
 const order=db.prepare("SELECT * FROM orders WHERE id=?").get(Number(req.params.id));
 if(!order) return res.status(404).json({error:"سفارش پیدا نشد."});
 db.prepare("UPDATE orders SET status=?,updated_at=CURRENT_TIMESTAMP WHERE id=?").run(status,order.id);
 notify("order_status","وضعیت سفارش تغییر کرد",`وضعیت سفارش ${order.code} به ${status} تغییر کرد.`,order.id);
 res.json({ok:true});
});

app.get("/api/events",owner,(req,res)=>{
 res.set({ "Content-Type":"text/event-stream", "Cache-Control":"no-cache", "Connection":"keep-alive" });
 res.flushHeaders();
 let last=0;
 const send=()=>{
  const rows=db.prepare("SELECT * FROM notifications WHERE id>? ORDER BY id").all(last);
  for(const n of rows){ last=n.id; res.write(`data: ${JSON.stringify(n)}\\n\\n`); }
 };
 send();
 const timer=setInterval(send,2500);
 req.on("close",()=>clearInterval(timer));
});
app.get("*",(req,res)=>res.sendFile(path.join(ROOT,"public","index.html")));
app.listen(PORT,()=>console.log(`VORTEX site listening on ${PORT}`));
