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
- เติมหยกในโหมด dev (เฟส 7): ในเกมกด **J** (ร้านหยก) → "เติมหยก" → เลือกแพ็กเกจ → "จำลองการชำระเงิน" — ใช้ `MockPaymentProvider` ซึ่งเปิดได้เฉพาะเมื่อ `PAYMENT_PROVIDER=mock` และ `NODE_ENV` ไม่ใช่ `production`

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
tools/map-pipeline  สคริปต์ Blender/แปลงแพ็ก CC0 (ฉาก ตัวละคร มอน อาวุธ) + ตัวแปลง source.glb → client glb / navgrid / meta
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
- [x] โมเดลใช้ rig มาตรฐาน 17 กระดูก + อนิเมชัน ยืน/เดิน/วิ่ง/โจมตี/ตาย, อาวุธ 4 แบบติดที่ `attach_hand_R` (ตอนนี้เป็นโมเดลจริงแล้ว ดูหัวข้อ "โมเดลตัวละครและฉาก")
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
- [x] กดตีบวกรัว (พร้อมกันหลาย request / สอง process) ไอเทมไม่ซ้ำ หินไม่ถูกใช้ซ้ำ (`apps/game-server/test/equipment.store.test.ts`, `phase5.equipment.room.test.ts`)

**เฟส 5 — ผู้ติดตาม (ทหารรับจ้าง / ขุนพล)**

- [x] ทหารรับจ้าง: ค่ายรับสมัคร (ผู้สมัครสุ่ม ★1–★3 + นิสัย + ถิ่นกำเนิด, รีเฟรชทุก 4 ชม.), ทอยการเติบโตทุกเลเวล, ค่าจ้างรายวัน/ขวัญกำลังใจ/หนีทัพ, ต้นไม้เลื่อนขั้น 5 ขั้น 6 สาย + ป้ายเลื่อนขั้น/วัตถุดิบสาย (ดรอปจากมอน), ครูฝึก, ตำราเปลี่ยนสาย, บาดเจ็บ/พัก/ยาสมานแผล, ค่ายทหาร 10→40 ช่อง
- [x] ขุนพลในประวัติศาสตร์ 35 คน (ข้อมูลใน `generals.json`): ตู้อัญเชิญพร้อม pity และแสดงอัตรา (ต่อครั้ง/รวมการันตี/ต่อขุนพล) ในเกม, รวมดาว 1/2/4/8/16/32 + วิญญาณแทนตัว, ร้านแลกแต้มอัญเชิญ, เลเวล/ความภักดี/สายสัมพันธ์/ยศขั้นต่ำ — จ่ายด้วยหยก/หยกผูกมัด (ledger) ส่วนการเติมเงินจริงรอเฟส 7
- [x] AI ผู้ติดตามฝั่ง server: ติดตาม/เลือกเป้า/ใช้สกิล/ถอยเมื่อ HP ต่ำ, คำสั่ง ติดตาม/บุก/ป้องกัน, จำนวนช่องตามยศ; ผู้เล่นอื่นเห็นผ่าน AOI และ client วาดด้วยโมเดล placeholder
- [x] gacha 1,000,000 ครั้ง อัตราตรง ±0.1% และ pity ทำงาน (`packages/shared/test/gacha.test.ts`)
- [x] รวมดาวคนละขุนพล / คนละดาว ถูกปฏิเสธ (`packages/shared/test/followers.test.ts`, `apps/game-server/test/followers.store.test.ts`)
- [x] เลื่อนขั้นไม่มีป้าย / เลเวลไม่ถึง ถูกปฏิเสธ, กดเลื่อนขั้นรัว ๆ (พร้อมกัน ทั้งใน store สองตัวและผ่าน websocket) ใช้ป้ายครั้งเดียว (`followers.store.test.ts`, `phase5.followers.room.test.ts`)
- [x] load test 150 ผู้เล่น × ผู้ติดตาม 3 (`pnpm loadtest -- --bots 150 --seconds 60`): tick p99 ≈ 8–9.9 ms (ไม่มีผู้ติดตาม ≈ 4.8 ms), patch p99 ≈ 16–24 ms (บอทรันบนเครื่องเดียวกับ server)

**เฟส 6 — ราชสำนัก (ยศ ความโปรดปราน สอบจอหงวน ฎีกา ขันที, GAME_SPEC 7)**

- [x] ยศสองสาย (ทหาร / พลเรือน) 9 ขั้น (`ranks.json`): เลือกสายตอนเข้าสำนัก, เลื่อนขั้น 9→3 ที่ขุนนางราชสำนักด้วยเลเวล + ผลงานรบ/ผลงานปกครอง + ความโปรดปราน + ค่าธรรมเนียม (สายพลเรือนต้องมีผลสอบ), ขั้น 1–2 จำกัดจำนวนและจัดอันดับใหม่ทุกสัปดาห์ — ทุกการเปลี่ยนยศ/ผลงาน/ความโปรดปราน/สถานะมีแถวใน `CourtLedger`
- [x] ความโปรดปราน 0–10,000 (`court.json`): เปิดเมื่อทำราชโองการรายวันครั้งแรก (บทฝึก 8), ราชโองการ/บรรณาการ/ของหายาก/บอส/สอบ/เข้าเฝ้า/ขันที, ลดเอง 1%/วันตามวันของ server + หักเมื่อไม่ทำราชโองการเกิน 3 วัน, ต่ำกว่า 500 ถูกเนรเทศ → ไถ่โทษ (ปราบศัตรู 100 ตัว) หรือเป็นกบฏ (บันทึกใน `AuditLog`), รางวัลตามระดับ (ฉายา ตำลึง อาวุธพระราชทาน ราชองครักษ์ อภิเษก +5% ทั้งซีซัน) ซีซันละครั้ง
- [x] ฮ่องเต้ NPC ตามซีซัน (`emperors.json`, ตรวจด้วย Zod + ตรวจข้ามไฟล์ตอนโหลด): ฮั่นอู่ตี้ / อู่เจ๋อเทียน / ซ่งฮุยจง แต่ละองค์มีสิ่งที่โปรด/ไม่โปรดและตัวคูณคะแนนต่อกิจกรรม
- [x] สอบจอหงวนทุกวันเสาร์ 20:00–21:00 (เวลาไทย): สุ่มคำถาม 10 ข้อ + สลับตัวเลือกต่อคนบน server, ข้อละ 20 วินาที, เฉลยอยู่ใน `exam_questions.json` ที่เฉพาะ server โหลด (`@mk7/shared/exam`), ผลสอบ ซิ่วไฉ/จวี่เหริน/จิ้นซื่อ และสามอันดับแรก จอหงวน/ปั้งเหยี่ยน/ทั่นฮวา
- [x] ฎีกากล่าวโทษ (ยศขั้น 3 ขึ้นไป สัปดาห์ละครั้ง 5,000 ตำลึง, หลักฐานจาก `BattleTrophy`, ขั้น 2 ขึ้นไปลงความเห็น 24 ชม.) และเหตุการณ์ขันทีรายสัปดาห์ 6 เรื่องจากขันทีในประวัติศาสตร์ (จ้าวเกา เกาลี่ซื่อ ถงก้วน เว่ยจงเสียน จางรั่ง หลิวจิ่น)
- [x] งานตามเวลา (`courtJobs.ts`) รันใน game-server ด้วยนาฬิกา server ที่ฉีดได้ในเทสต์: ลดความโปรดปรานรายวัน, จัดอันดับยศรายสัปดาห์, มอบฉายาสอบ, ตัดสินฎีกา — ทุกงานมี job key จึงรันซ้ำ/สอง process พร้อมกันแล้วไม่เกิดผลซ้ำ
- [x] เลื่อนยศโดยไม่มีผลงาน / ผลสอบ / เลเวล / ตำลึงพอ ถูกปฏิเสธ, กดเลื่อนยศรัวจากสอง process เลื่อนครั้งเดียวและหักค่าธรรมเนียมครั้งเดียว (`apps/game-server/test/court.store.test.ts`, `phase6.court.room.test.ts`, `packages/shared/test/court.test.ts`)
- [x] ตรวจคำตอบสอบบน server เท่านั้น ไม่ส่งเฉลยไป client, ตอบข้อเดิมซ้ำ / ข้ามข้อ / ตอบหลังหมดเวลา ถูกปฏิเสธ, เริ่มสอบได้ครั้งเดียวต่อรอบแม้สอง process เริ่มพร้อมกัน (`court.store.test.ts`, `phase6.court.room.test.ts`, `court.test.ts`)
- [x] ความโปรดปรานใช้นาฬิกา server: ลด 1% ต่อวันครั้งเดียวต่อวัน, หักเมื่อขาดราชโองการ, เนรเทศเมื่อต่ำกว่า 500 พร้อม ledger + audit, ตัวคูณตามฮ่องเต้ของซีซัน (`court.store.test.ts`, `court.test.ts`)
- [x] ฎีกาส่งรัว (10 request จากสอง process / ผ่าน websocket) ยื่นได้ฉบับเดียวและหักเงินครั้งเดียว, ตัดสินพร้อมกันหลายตัวตัดสินครั้งเดียว (`court.store.test.ts`, `phase6.court.room.test.ts`)
- [x] หน้าต่างราชสำนัก (O) ฝั่ง client: ยศ/ผลงาน/ราชโองการ/เลื่อนยศ/เข้าเฝ้า/ขันที/เนรเทศ, บรรณาการ/รางวัล, ห้องสอบ, ฎีกา; เลือกสายยศในหน้าเลือกสำนัก (`apps/client/test/phase6.court.test.ts`)

**เฟส 7 — สกุลเงิน Item Mall เติมเงิน (GAME_SPEC 3.2, 3.5, 3.6)**

- [x] Wallet + ledger: หยก / หยกผูกมัด / ตำลึง อยู่ใน `Wallet` ต่อตัวละคร ทุกการเปลี่ยนยอดอยู่ใน DB transaction เดียวกับ ledger (`topup`, `topup_first_bonus`, `topup_refund`, `mall_purchase`, `monthly_stipend`) — **หยกผูกกับตัวละคร** (ตัดสินใจหัวข้อ 13): คำสั่งซื้อระบุตัวละครที่จะรับหยก, กาชา/ร้าน/ตลาด (เฟส 8) และ ledger ทำงานต่อตัวละครอยู่แล้ว และหยกไม่ข้ามเซิร์ฟเวอร์
- [x] Item Mall (`shop.json`): 6 หมวดตามสเปก (ชุดแฟชั่น/สกิน และสัตว์ขี่ขึ้น "เร็วๆ นี้" จนกว่าระบบรูปลักษณ์/สัตว์ขี่ในเฟส 9), ตั๋วอัญเชิญ, ป้ายเลื่อนขั้นไม้/ทองแดง/เงิน/ทอง (ทอง 2 ใบ/สัปดาห์), ตำราเปลี่ยนสาย, ประกาศรับสมัครด่วน, ขยายค่ายทหาร, ขยายกระเป๋า, ตำราเร่งฝึก (ค่ายออฟไลน์ 16 ชม. 30 วัน), ป้ายราชโองการเพิ่ม, โอสถเร่งปัญญา (EXP ×1.5 60 นาที); จำกัดจำนวนต่อบัญชี (วัน/สัปดาห์/ตลอดไป), สินค้าช่วงเวลาจำกัด, ส่วนลด, หมวดที่ใช้หยกผูกมัดได้
- [x] ซื้อ: client ส่ง `mallBuy {productId, quantity, idempotencyKey, pay}` → game-server คิดราคาจาก config ของตัวเอง ตัดหยก ใส่ของ บันทึก `ShopPurchase` (unique ต่อตัวละคร+key) และ audit log ในธุรกรรมเดียว (ล็อก Account → Character)
- [x] `PaymentProvider` + `MockPaymentProvider` (`apps/api-server/src/payments/`): `POST /payments/orders` (ราคาจาก `topup.json`) → webhook `POST /payments/webhook/:provider` ตรวจลายเซ็น HMAC-SHA256 ของ `timestamp.body` แบบ constant-time + อายุ timestamp ±5 นาที → ตรวจยอด/สกุลเงิน → `PAID` + เพิ่มหยกครั้งเดียว (ล็อกแถว order + `providerTxnId` unique) → แจ้งห้องเกมผ่าน Redis → client ได้ `topupCredited`; refund หักหยกคืนได้ถึงติดลบ; Mock เปิดใน production ไม่ได้ (ทั้งตอนโหลด env และใน constructor) และมีปุ่มจำลองจ่ายเงินสำหรับ dev
- [x] แพ็กเกจรายเดือน "เบี้ยหวัดขุนนาง": หยกผูกมัด 100/วัน 30 วัน กดรับตามวันของ server วันละครั้ง ซื้อซ้ำต่ออายุ หมดแล้วรับไม่ได้; โปรเติมครั้งแรก ×2 ครั้งเดียวต่อบัญชี
- [x] UI: หน้าต่างร้านหยก (J) แยกหมวด ราคา ส่วนลด เหลือกี่ชิ้น ยืนยันก่อนซื้อ, หน้าต่างเติมหยก, ยอดหยกบนเมนู, รับเบี้ยหวัด — ข้อความใน `locales/*.json`
- [x] ส่ง webhook เดิม 10 ครั้ง (ทีละครั้งและพร้อมกัน) ได้หยกครั้งเดียว, ลายเซ็นผิด/body ถูกแก้/ไม่มีลายเซ็น/timestamp หาย/เก่า/อนาคต ถูกปฏิเสธ (`apps/api-server/test/payments.test.ts`)
- [x] ซื้อรัวด้วย idempotencyKey เดิม (พร้อมกัน ทั้ง process เดียวและสอง process / ผ่าน websocket) ตัดหยกครั้งเดียวและได้ผลเดิมกลับ (`apps/game-server/test/phase7.mall.store.test.ts`, `phase7.room.test.ts`)
- [x] เบี้ยหวัด: รับซ้ำวันเดียวกัน/พร้อมกัน/หลังหมดอายุไม่ได้; โปรครั้งแรกครั้งเดียวต่อบัญชีแม้จ่ายพร้อมกันหลายตัวละคร (`phase7.mall.store.test.ts`, `payments.test.ts`, `packages/shared/test/mall.test.ts`)

ตัวแปร `.env` ใหม่ (ดู `.env.example`):

| ตัวแปร                               | ความหมาย                                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------------------------- |
| `PAYMENT_PROVIDER`                  | `none` (ปิดเติมเงิน, ค่าเริ่มต้น) หรือ `mock` (dev/test เท่านั้น — ถ้า `NODE_ENV=production` server ไม่ยอมเปิด) |
| `MOCK_PAYMENT_WEBHOOK_SECRET`       | กุญแจ HMAC ที่ mock ใช้เซ็น webhook (≥ 32 ตัวอักษร สุ่มเอง ห้าม commit)                                     |
| `PAYMENT_WEBHOOK_TOLERANCE_SECONDS` | webhook ที่ timestamp ห่างจากนาฬิกา server เกินนี้ถูกปฏิเสธ (กันส่งซ้ำ) ค่าเริ่มต้น 300                           |

## โมเดลตัวละครและฉาก (ลายเส้นหมึก)

โมเดลมาจากแพ็กฟรีไลเซนส์ CC0 (KayKit ของ Kay Lousberg และ Quaternius ดูรายชื่อใน `apps/client/public/assets/CREDITS.md`) แปลงด้วยสคริปต์ใน `tools/map-pipeline` ส่วนที่ยังสร้างเองด้วยสคริปต์ Blender คือหมูป่า หุ่นฟาง ทวน พัด และกอหญ้า ตัวแพ็กไม่ได้ commit เข้า repo มีแค่ไฟล์ที่แปลงแล้ว ไม่ใช้ asset ที่ริปมาจากเกมอื่น

- **ตัวละคร** มาจาก KayKit Character Pack: Adventurers ของ Kay Lousberg (CC0 ดู `apps/client/public/assets/CREDITS.md`) แปลงด้วย `tools/map-pipeline/src/kaykit.ts` เป็น 5 ตัวบน rig เดียวกัน: `rogue.glb` (ผู้เล่น), `knight.glb` (ครูฝึก ทูต ทหารรับจ้าง ขุนพล), `mage.glb` ตัดหมวกแม่มดออกให้เป็นบัณฑิตมวยผม (อาจารย์สำนัก พ่อค้า ขุนพลที่ถือพัด), `barbarian.glb` (หัวหน้าโจร ช่างตีเหล็ก), `rogue_hooded.glb` (โจร) — เก็บแค่ท่า idle/walk/run/attack/die, ถอดอาวุธที่ติดมากับตัว, เพิ่มจุด `attach_hand_R` ที่ `handslot.r`; ตัวละครใช้ texture atlas จึงย้อมสีได้เฉพาะผ้าคลุมหลัง (วัสดุ `cloth`) ตาม NPC/สาย/ขุนพล
- **มอน**: หมาป่า (Ultimate Animated Animals) และหมูป่า (หมูจาก Lowpoly Animated Farm Animal Pack ย้อมสีเข้มและเพิ่มเขี้ยว) มาจาก Quaternius (CC0) แปลงด้วย `blender/import_monsters.py`; หุ่นฟางยังสร้างใน `blender/make_models.py`
- **อาวุธ** (`src/kaykit.ts`): ดาบและหน้าไม้จาก KayKit, ทวนพู่แดงและพัดสร้างในสคริปต์ — ทุกชิ้นอยู่ในพิกัดของ `handslot.r` (ด้ามที่จุดกำเนิด ใบไปทาง +Y); ทวนกับพัดหมุนให้ตั้งตรงข้างตัวในท่า idle
- **ฉาก** (`blender/scenes.py`, `blender/mk7_kaykit.py`): ใช้ชิ้นส่วนจาก [KayKit Medieval Hexagon Pack](https://github.com/KayKit-Game-Assets/KayKit-Medieval-Hexagon-Pack-1.0) ของ Kay Lousberg (CC0, ดู `apps/client/public/assets/CREDITS.md`) — บ้าน หอคอยประตูค่าย ค่ายบัญชาการ (barracks) เต็นท์ รั้วไม้ กำแพงหิน ธงสำนัก เป้าซ้อมยิง ชั้นวางอาวุธ บ่อน้ำ ถัง ลัง กระสอบ ต้นไม้ หิน พืชน้ำ และแนวป่า/ภูเขานอกขอบแผนที่ ปรับขนาดเป็นเมตร (ตัวละครสูง ~2 m บ้าน ~6 × 4.5 m) ใช้ texture atlas เดียวกันทั้งโซน; กอหญ้ายังเป็นแบบ procedural (`mk7_props.py`) — พร็อพทั้งโซนรวมเป็น mesh เดียว (`zone_props`) ส่วนกล่อง/กำแพง/ลำต้นเดิมที่ใช้คำนวณ navgrid ยังอยู่ที่เดิมแต่ติด `mk7_helper` (ไม่ส่งไป client) ทำให้ navgrid และจุดเกิดไม่เปลี่ยนเลย
- ดูโมเดลได้เร็วๆ ด้วย `?sandbox` (หรือ `?sandbox&zone=changan_outskirts`) ซึ่งมีครบทุกชุด

สร้างใหม่ (ใช้ Blender หรือโมดูล `bpy` จาก PyPI: `pip install bpy`) — ฉากต้องมีแพ็ก KayKit อยู่ใน `$MK7_KAYKIT_DIR` (ค่าเริ่มต้น `/tmp/kk`; ไม่ commit แพ็กเข้า repo มีแค่ไฟล์โซนที่สร้างแล้ว):

```bash
git clone --depth 1 https://github.com/KayKit-Game-Assets/KayKit-Medieval-Hexagon-Pack-1.0 /tmp/kk/KayKit-Medieval-Hexagon-Pack-1.0
# ตัวละครและอาวุธ: ดาวน์โหลด KayKit Character Pack: Adventurers 1.0 (https://kaylousberg.itch.io/kaykit-adventurers
# หรือ github.com/KayKit-Game-Assets) แล้วชี้ไปที่โฟลเดอร์ที่แตกไฟล์ (ไม่ commit ตัวแพ็กเข้า repo)
pnpm --filter @mk7/map-pipeline kaykit /abs/path/KayKit-Character-Pack-Adventures-1.0   # เขียนลง apps/client/public/assets
# หมาป่า/หมูป่า: โฟลเดอร์ที่มี Wolf.gltf (Ultimate Animated Animals) และ Pig.gltf + Pig.bin (Lowpoly Animated Farm Animal Pack) ของ Quaternius
python tools/map-pipeline/blender/import_monsters.py -- /abs/path/glTF apps/client/public/assets
python tools/map-pipeline/blender/make_models.py -- apps/client/public/assets
for z in test_plain changan_outskirts graduation_camp; do
  python tools/map-pipeline/blender/make_sample_scene.py -- $z /tmp/$z.blend tools/map-pipeline/samples/$z.source.glb
  pnpm map:build $z
done
```

## สิ่งที่ยังค้าง / ตัดสินใจภายหลัง

- `TODO` ในโค้ดตามหัวข้อ 13–14 ของสเปก: ผู้ให้บริการอีเมลจริง, ระยะเวลากู้คืนตัวละครที่ลบ, ขั้นตอนลบข้อมูลตาม PDPA, การบีบอัด texture เป็น KTX2 (ต้องมี `toktx`), แชนแนลอัตโนมัติ
- refresh token เก็บใน localStorage ไปก่อน ควรย้ายไป httpOnly cookie เมื่อ api กับ client อยู่โดเมนเดียวกัน
- ขนาด bundle ของ client ~720 KB (gzip) ส่วนใหญ่เป็น glTF loader ของ Babylon — ลดได้ภายหลัง
- เฟส 5 ผู้ติดตาม: อุปกรณ์ของทหารรับจ้าง/ขุนพล (รอระบบอุปกรณ์), ตำแหน่ง NPC ค่ายรับสมัคร/ครูฝึกอยู่ใน `followers.json` จนกว่าจะใส่ในฉาก Blender, ข่มกันของสายทหารใช้ในศึกทหาร (เฟส 8), โบนัสสายสัมพันธ์ยังไม่มีผลกับตัวผู้เล่น
- เฟส 6 ราชสำนัก: เมืองหลวง/วัง/เขตหลิงหนานสำหรับผู้ถูกเนรเทศ, ฝ่ายกบฏ (โบนัสล้อมเมือง ค่าหัว), คะแนนจากศึกล้อมเมือง/ภาษีเมือง/ยอมจำนน, ถ้วยรางวัลจาก PvP, ฎีกากล่าวโทษกิลด์ และแจ้งเตือนข้าม process ผ่าน world-service (เฟส 8); ย้ายงานตามเวลาไป `worker` (เฟส 10); วันเริ่มซีซันจริงและสิ่งที่รีเซ็ตเมื่อเปลี่ยนซีซัน, การเปลี่ยนสายยศ, คลังข้อสอบเพิ่มเติม (หัวข้อ 13)
- เฟส 7: payment gateway จริง (Opn/2C2P/Stripe — ต้องจดทะเบียนธุรกิจและผ่าน KYC) ต่อเข้ากับ `PaymentProvider`, การยืนยันอีเมลก่อนเติมเงิน (`topup.json requireVerifiedEmail` ปิดไว้จนกว่าจะมี flow ยืนยันอีเมล), ของรางวัลสะสมยอดเติม, ข้อจำกัดเพิ่มเติมเมื่อหยกติดลบหลัง refund, ไอเทมที่ซื้อด้วยหยกผูกมัดให้เป็นของผูกมัดเมื่อมีตลาด (เฟส 8), ชุดแฟชั่น/สกิน/สัตว์ขี่ (เฟส 9), ลบตัวละครที่มีหยกแล้วหยกหายไปด้วย (ผูกกับเรื่องระยะเวลากู้คืนตัวละคร หัวข้อ 13), ระบบจำกัดการใช้จ่ายสำหรับผู้เล่นอายุน้อย (หัวข้อ 14)
