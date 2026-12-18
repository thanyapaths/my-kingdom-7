# My Kingdom 7

2.5D MMORPG แนวจีนโบราณบนเว็บเบราว์เซอร์ — สเปกหลักอยู่ที่ [GAME_SPEC.md](GAME_SPEC.md) และพัฒนาทีละเฟสตามหัวข้อ 12

**สถานะ:** เฟส 0 (ตั้งโปรเจกต์) และเฟส 1 (Login และตัวละคร)

## เริ่มใช้งาน

ต้องมี Node.js ≥ 22.12, pnpm 10 และ Docker (สำหรับ Postgres + Redis)

```bash
cp .env.example .env          # แล้วเปลี่ยน JWT_SECRET เป็นค่าสุ่มยาวๆ
pnpm install
pnpm db:up                    # Postgres + Redis ผ่าน docker compose
pnpm db:deploy                # สร้างตารางตาม migration
pnpm dev                      # client :5173, api-server :3000, game-server :2567
```

- เปิด http://localhost:5173 → สมัคร → สร้างตัวละคร → เข้าเกม (เดินด้วย WASD, ซูมด้วยล้อเมาส์หรือ +/−, หมุนกล้อง Q/E)
- อีเมลรีเซ็ตรหัสผ่านในโหมด dev จะพิมพ์ออกที่ log ของ api-server
- ฉากทดสอบแบบไม่ต่อเซิร์ฟเวอร์: http://localhost:5173/?sandbox=1 (มีตัวนับ fps มุมซ้ายบน)

## คำสั่ง

| คำสั่ง                                           | ทำอะไร                                                                              |
| ---------------------------------------------- | ----------------------------------------------------------------------------------- |
| `pnpm dev`                                     | รัน client + api-server + game-server พร้อมกัน                                         |
| `pnpm test`                                    | Vitest ทุกแพ็กเกจ (ต้องเปิด Postgres ไว้ ใช้ฐาน `mk7_test`)                               |
| `pnpm lint` / `pnpm format` / `pnpm typecheck` | ESLint / Prettier / TypeScript strict                                               |
| `pnpm map:build [zone] [source.glb]`           | map pipeline: ฉาก Blender → `.glb` (client) + `navgrid.json` + `meta.json` (server) |
| `pnpm db:migrate`                              | สร้าง migration ใหม่หลังแก้ `packages/db/prisma/schema.prisma`                          |

## โครงสร้าง

```
apps/client         Babylon.js + UI overlay (vanilla TS) — login, เลือกตัวละคร, ฉาก 2.5D
apps/api-server     Fastify — auth, บัญชี, ตัวละคร
apps/game-server    Colyseus — room ต่อโซน, 20 tick/วินาที, server ตัดสินการเดิน
packages/shared     data/ (JSON ค่าเกม), schemas/ (Zod), formulas/ (สูตร + navgrid), auth/ (JWT)
packages/db         Prisma schema + migrations
tools/map-pipeline  สคริปต์ Blender + ตัวแปลง source.glb → client glb / navgrid / meta
locales/            ข้อความในเกม th.json / en.json
```

## เกณฑ์ผ่านของแต่ละเฟส

**เฟส 0**

- [x] `pnpm dev` เปิด client + api + game-server ได้
- [x] `pnpm test` ผ่าน
- [x] map pipeline ต้นแบบ: ฉากตัวอย่างสร้างใน Blender (สคริปต์ `make_sample_scene.py`) → `.glb` + `navgrid.json` และมีเทสต์ยืนยันว่าไฟล์ที่ commit ตรงกับผลการ build ใหม่
- [ ] ฉากทดสอบ 60 fps บน PC — ต้องวัดบนเครื่องจริงที่มี GPU (เปิด `?sandbox=1` ดูตัวนับ fps); ในเครื่อง CI ที่เรนเดอร์ด้วย CPU ได้แค่ 3–5 fps ซึ่งใช้วัดไม่ได้

**เฟส 1**

- [x] สมัคร / ล็อกอิน / รีเฟรชโทเค็น (หมุนทุกครั้ง, ใช้ซ้ำแล้วตัดทั้ง session) / ลืมรหัสผ่าน (ลิงก์ 30 นาที)
- [x] login ผิด 5 ครั้งใน 15 นาที (ต่อ IP + บัญชี) ถูกล็อก
- [x] เข้า game room ไม่ได้ถ้าไม่มี token / token ปลอม / session ถูกแทนที่ / ไม่ใช่ตัวละครของตัวเอง
- [x] login ซ้อน → เตะ session เก่า (ทั้ง API และใน game room)
- [x] สร้าง / ลบ / เลือกตัวละคร, ไม่เกิน 3 ตัวต่อเซิร์ฟเวอร์ (กันการสร้างพร้อมกันด้วย row lock), ทุกตัวเริ่มเป็นทหารฝึกหัด
- [x] test ครอบ auth

## สิ่งที่ยังค้าง / ตัดสินใจภายหลัง

- `TODO` ในโค้ดตามหัวข้อ 13–14 ของสเปก: ผู้ให้บริการอีเมลจริง, ระยะเวลากู้คืนตัวละครที่ลบ, ขั้นตอนลบข้อมูลตาม PDPA, การบีบอัด texture เป็น KTX2 (ต้องมี `toktx`), แชนแนลอัตโนมัติ
- refresh token เก็บใน localStorage ไปก่อน ควรย้ายไป httpOnly cookie เมื่อ api กับ client อยู่โดเมนเดียวกัน
- ขนาด bundle ของ client ~720 KB (gzip) ส่วนใหญ่เป็น glTF loader ของ Babylon — ลดได้ภายหลัง
