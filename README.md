# My Kingdom 7

2.5D MMORPG แนวจีนโบราณบนเว็บเบราว์เซอร์ — สเปกหลักอยู่ที่ [GAME_SPEC.md](GAME_SPEC.md) และพัฒนาทีละเฟสตามหัวข้อ 12

**สถานะ:** เฟส 0 (ตั้งโปรเจกต์), เฟส 1 (Login และตัวละคร), เฟส 2 (โลก การเดิน การต่อสู้พื้นฐาน)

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
| `pnpm loadtest -- --bots 150 --seconds 60`     | load test: บอท 150 ตัวในโซนเดียว อ่าน `/metrics` ของ game-server แล้วตัดสิน p99 ≤ 10ms    |

## โครงสร้าง

```
apps/client         Babylon.js + UI overlay (vanilla TS) — login, เลือกตัวละคร, ฉาก 2.5D
apps/api-server     Fastify — auth, บัญชี, ตัวละคร
apps/game-server    Colyseus — room ต่อโซน, 20 tick/วินาที; sim/ (World, A*, spatial hash, AI มอน), store.ts (ไอเทม/เงิน + ledger), rates.ts (ตัวคูณ hot reload)
packages/shared     data/ (JSON ค่าเกม), schemas/ (Zod), formulas/ (สูตร + navgrid), auth/ (JWT)
packages/db         Prisma schema + migrations
tools/map-pipeline  สคริปต์ Blender (ฉาก + โมเดล placeholder) + ตัวแปลง source.glb → client glb / navgrid / meta
tools/loadtest      บอท load test (Colyseus client)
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

**เฟส 2**

- [x] โซนแรก ชานเมืองฉางอาน (ค่ายฝึก + ทุ่งหมูป่า ป่าโจร หุบหมาป่า แม่น้ำมีจุดข้าม) สร้างจาก Blender ผ่าน map pipeline
- [x] โมเดล placeholder ใช้ rig มาตรฐาน 17 กระดูก + อนิเมชัน ยืน/เดิน/วิ่ง/โจมตี/ตาย, อาวุธ 4 แบบติดที่ `attach_hand_R`
- [x] เดินด้วย WASD (ส่งแค่ทิศ) และคลิกพื้น (A* บน navgrid ฝั่ง server มีงบ node ต่อ tick)
- [x] ส่งตำแหน่งปลอม / เดินทะลุกำแพงหรือลงน้ำ → server ไม่ยอม (ทดสอบใน `apps/game-server/test/room.test.ts`)
- [x] มอน 3 ชนิด + บอส (AI ฝั่ง server: หลับ/เดินเล่น/ไล่/โจมตี/ดึงกลับ), โจมตีปกติ, EXP/เลเวล, ปราณ, ตายแล้วเกิดใหม่
- [x] ดรอปสุ่มฝั่ง server เข้ากระเป๋าผู้มีสิทธิ์ (ดาเมจ ≥ 10%) + กล่องของตกค้าง 7 วัน/100 ชิ้น + ตัวกรองดรอป ทุกการเปลี่ยนเงิน/ของมี ledger ใน transaction เดียว
- [x] ตัวคูณ `rates.json` / `rate_events.json` แก้ไฟล์แล้วมีผลทันที กระจายผ่าน Redis pub/sub
- [x] AOI (StateView ต่อ client รัศมี 45 m), spatial hash, `/metrics` (tick และ patch p50/p99 ต่อ room)
- [x] load test 150 บอทในโซนเดียว: tick p99 ≈ 7 ms (บอทรันบนเครื่องเดียวกับ server)

**เฟส 3**

- [x] ทหารฝึกหัด + ภารกิจฝึก Lv 1–10 (`quests.json`), ลานทดสอบสำนัก (ลองสกิลสำนัก 2 นาที), ศึกจบการฝึกเป็น instance แยกต่อผู้เล่น + ปุ่มออก, รีเซ็ตแต้มฟรี
- [x] คัมภีร์ → ศึกษา → ตรัสรู้, อัปเลเวลสกิลด้วยปราณ, เส้นลมปราณ, เข้าสำนัก 6 แห่ง / เลื่อนขั้น / หนังสือลาออก (สกิลสำนักเดิมใช้ไม่ได้ กลับเข้าใหม่ได้ขั้นเดิม)
- [x] แปดวิถี + คู่ปรับ / คู่ผสาน / ธาตุไฟเข้าแทรก, คอมโบ, ท่วงท่า, hotbar 10 ช่อง
- [x] ยิงสกิลก่อนคูลดาวน์ถูกปฏิเสธ (`apps/game-server/test/skills.test.ts`, `phase3.room.test.ts`)
- [x] test สูตรดาเมจและตัวคูณวิถี (`packages/shared/test/combat.test.ts`, `progression.test.ts`)

**เฟส 4**

- [x] หน้าตั้งค่าองครักษ์ผู้ภักดี (B): รัศมีล่า, มอนเป้าหมาย, ลำดับสกิล, ใช้ยาเมื่อ HP/MP ต่ำ, เก็บของตามเกรด, กลับค่ายเมื่อกระเป๋าเต็ม — server ตรวจทุกค่า; ออโต้รันฝั่ง client แต่ส่ง intent เหมือนเล่นเอง, กดเดิน/โจมตีเองแล้วออโต้หยุด
- [x] ป้ายราชโองการ: ฟรี 4 ชม./วัน (ตามวันของ server), สะสมสูงสุด 12 ชม., ซื้อด้วยตำลึง 2 ครั้ง/วัน, หักเวลาด้วยนาฬิกา server, ระหว่างออโต้ได้ EXP/ปราณ 80% ทุกการเปลี่ยนมี ledger (`bot_seconds`)
- [x] ฝึกในค่ายออฟไลน์ + หน้าต่างสรุปรางวัล, กด "รับ" แล้ว server เป็นผู้เพิ่มของ (รับซ้ำไม่ได้), อัปเกรดค่ายด้วยตำลึง
- [x] แก้เวลาเครื่อง client แล้วรางวัล AFK ไม่เปลี่ยน (`apps/game-server/test/phase4.room.test.ts`)
- [x] เพดาน 12 ชม. ทำงาน (`phase4.room.test.ts`, `phase4.store.test.ts`, `packages/shared/test/progression.test.ts`)

**เฟส 5 — อุปกรณ์ (อาวุธและอุปกรณ์, GAME_SPEC 6)**

- [x] ช่องสวมใส่ 7 ช่อง, สีระดับไอเทม, ออปชั่นสุ่ม (`item_options.json`: มอน 0–2 บรรทัด 40–80%, บอส 1–3 บรรทัด 50–90% + ออปชั่นพิเศษโอกาสต่ำ, คราฟต์ 2–4 บรรทัด 60–100%)
- [x] ตีบวก +0..+10 ที่ช่างตีเหล็กเฒ่าโอว (ค่ายชานเมืองฉางอาน): หินตีบวกตามเลเวลไอเทม + ตำลึง, แต้มสะสมความล้มเหลว +3%/ครั้ง, ยันต์คุ้มกัน / ยันต์มงคล, ไอเทมไม่แตก, +6 ขึ้นไปประกาศในโซน (ปิดได้), +10 อาวุธเรืองแสง — ตาราง `enhance.json` × `enhanceSuccess`
- [x] คราฟต์: สายช่าง 5 สาย (เลือกได้ 2), เลเวลช่าง 1–100, สูตรจาก NPC / ตำราจากบอส / เควส (`recipes.json`), เกรด ธรรมดา/ดี/ยอดเยี่ยม/ชิ้นเอก × `craftGreatSuccess`, โบนัสเลเวลช่าง วัตถุดิบ และสำนักม่อจื๊อ (+5% เกรดสูง, +10% EXP ช่าง, อาวุธล้อมเมือง), ตัวเร่ง, ขัดเกลา + ตราผนึกออปชั่น, ย่อย, ลายเซ็นช่าง (`crafting.json`)
- [x] จำลองตีบวกและคราฟต์ 1,000,000 ครั้งได้อัตราตรง config ±0.1% (`packages/shared/test/equipment.test.ts`)
- [x] ของคราฟต์มีออปชั่นมากกว่าของดรอปทุกกรณีในชุดทดสอบ (`equipment.test.ts` — คราฟต์กับดรอปไอเทมเดียวกันด้วยดวงเดียวกัน; config ถูกตรวจตอนโหลดว่าการกระจายของคราฟต์ครอบงำของดรอป)
- [x] กดตีบวกรัว (พร้อมกันหลาย request / สอง process) ไอเทมไม่ซ้ำ หินไม่ถูกใช้ซ้ำ (`apps/game-server/test/equipment.store.test.ts`, `phase5.room.test.ts`)

## สิ่งที่ยังค้าง / ตัดสินใจภายหลัง

- `TODO` ในโค้ดตามหัวข้อ 13–14 ของสเปก: ผู้ให้บริการอีเมลจริง, ระยะเวลากู้คืนตัวละครที่ลบ, ขั้นตอนลบข้อมูลตาม PDPA, การบีบอัด texture เป็น KTX2 (ต้องมี `toktx`), แชนแนลอัตโนมัติ
- refresh token เก็บใน localStorage ไปก่อน ควรย้ายไป httpOnly cookie เมื่อ api กับ client อยู่โดเมนเดียวกัน
- ขนาด bundle ของ client ~720 KB (gzip) ส่วนใหญ่เป็น glTF loader ของ Babylon — ลดได้ภายหลัง
