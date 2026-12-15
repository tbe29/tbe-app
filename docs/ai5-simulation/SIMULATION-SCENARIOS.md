# AI-5 Simulation Scenarios (`docs/ai5-simulation/SIMULATION-SCENARIOS.md`)

Toàn bộ 20 kịch bản được chạy với `seed = 20261212` qua 4 mốc thời gian **`30`**, **`90`**, **`180`**, **`365`** ngày cho **5 Archetypes** tổng hợp:

| Archetype ID | Xác suất ngày hoạt động | Số Quest/ngày hoạt động | Phân bổ Category (`Study / TFT / Life`) | Phân bổ Difficulty (`E / N / H / Ep`) | Completion / Defer | Quãng nghỉ thiết kế |
|---|---|---|---|---|---|---|
| `casual_learner` | `0.35` | `1` | `45% / 25% / 30%` | `55% / 38% / 7% / 0%` | `78% / 14%` | Ngày 18 (`10d`), Ngày 110 (`14d`) |
| `consistent_learner` | `0.75` | `1–2` | `50% / 20% / 30%` | `20% / 55% / 22% / 3%` | `90% / 6%` | Ngày 150 (`7d`) |
| `intensive_learner` | `0.85` | `3–5` | `60% / 25% / 15%` | `10% / 35% / 40% / 15%` | `86% / 8%` | Ngày 45 (`9d`), Ngày 195 (`12d`) |
| `specialist` | `0.72` | `1–3` | `90% / 5% / 5%` | `15% / 45% / 32% / 8%` | `88% / 7%` | Không nghỉ dài cố định |
| `balanced_player` | `0.72` | `1–3` | `34% / 33% / 33%` | `22% / 48% / 24% / 6%` | `88% / 7%` | Ngày 90 (`8d`) |

Bổ sung kịch bản stress: `intensive_learner` (`365d`, `seed = 20261212`) với **Diminishing Returns** giảm 50% XP cho phần vượt `250 XP/ngày` trước khi đụng trần cứng `350 XP/ngày`.
