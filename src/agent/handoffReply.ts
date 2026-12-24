/**
 * v6: what the customer is told once a conversation has been handed off.
 *
 * Up to v5 the model wrote these replies itself, and sometimes promised things no tool had
 * returned: a refund "already in motion", staff who "will look after" a child. From v6 the model
 * only picks statements by id. Code writes the words, and fills in every status, amount, ticket
 * and time from the session, the booking and the policy engine.
 *
 * The rule for anything added here: a statement may say what is known, what is not confirmed, and
 * what the customer can do. It may never say what a colleague or airport staff will do.
 */
import { detectLanguages } from "@/lib/language";
import { alternativesFor, findBooking, flightForBooking } from "@/policy/data";
import { CABIN_RANK, POLICY_CONSTANTS, checkEntitlements } from "@/policy/rules";
import type { AlternativeFlight, Booking, Cabin, EntitlementResult, Flight, Remedy } from "@/policy/types";
import { refCode } from "./refs";
import type { SessionState } from "./types";

export type ReplyLang = "EN" | "ZH" | "ID";

export const HANDOFF_WAIT_MINUTES = 12;

/** Statement ids the model may pick, with the description it sees. `composeHandoffReply` sets their order. */
export const STATEMENTS = {
  acknowledge_worry: "Customer is worried: a short line of empathy",
  acknowledge_frustration: "Customer is annoyed or upset: a short line of empathy",
  cannot_promise: "Customer asks you to approve, guarantee or promise something: says you can't, and why",
  child_safety: "Unaccompanied minor only: what to do right now for the child at the airport",
  done_so_far: "What was issued or rebooked in this chat, with amounts and references",
  flight_status: "Current status of the customer's flight, and the reason",
  escort_status: "Unaccompanied minor only: whether airport staff are confirmed to be with the child",
  assistance_status: "Whether wheelchair or other special assistance is confirmed for a new flight",
  refund_status: "Whether a refund has been made or approved",
  rebooking_status: "Whether the booking has been moved to another flight",
  credit_status: "Whether the travel credit or cash compensation has been issued",
  options: "Alternative flights and refund on this booking that a colleague can decide on",
  out_of_scope: "Customer asks for something this chat can't do (new bookings, seats, baggage, points, payments)",
  cannot_confirm: "Customer asks something no other statement answers",
  next_steps: "Customer asks what to do now, or how long it takes",
} as const;

export type StatementId = keyof typeof STATEMENTS;
export const STATEMENT_IDS = Object.keys(STATEMENTS) as [StatementId, ...StatementId[]];

interface Context {
  lang: ReplyLang;
  session: SessionState;
  booking: Booking | null;
  flight: Flight | null;
  ent: EntitlementResult | null;
  minor: string | null;
  assisted: string | null;
}

function contextFor(session: SessionState, lang: ReplyLang): Context {
  const booking = session.verified_ref ? (findBooking(session.verified_ref) ?? null) : null;
  const ent = booking
    ? checkEntitlements(booking, {
        failed_auth: session.failed_auth,
        human_requests: session.human_requests,
        rebooked_departure: session.rebooked?.departure ?? null,
        refund_requested: session.refund_requested,
      }, { careRemediesUnderHandoff: true, overLimitRefundOnly: true })
    : null;
  const minor = booking?.passengers.find((p) => p.type === "unaccompanied_minor" || p.ssr.includes("UMNR"));
  const assisted = booking?.passengers.find((p) => p.ssr.some((s) => s !== "UMNR"));
  return {
    lang,
    session,
    booking,
    flight: booking ? flightForBooking(booking) : null,
    ent,
    minor: minor?.first_name ?? null,
    assisted: assisted?.first_name ?? null,
  };
}

// ---------------------------------------------------------------------------
// Formatting

const pick = (c: Context, t: Record<ReplyLang, string>) => t[c.lang];

export function money(lang: ReplyLang, currency: string, amount: number): string {
  // Bahasa Indonesia groups thousands with dots.
  return `${currency} ${amount.toLocaleString(lang === "ID" ? "id-ID" : "en-US")}`;
}

const MONTHS: Record<"EN" | "ID", string[]> = {
  EN: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  ID: ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"],
};

/** Local wall-clock time as written in the data: "12 Dec, 14:00". */
export function when(lang: ReplyLang, iso: string): string {
  const [, , month, day, time] = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(iso)!;
  if (lang === "ZH") return `${Number(month)}月${Number(day)}日 ${time}`;
  return `${Number(day)} ${MONTHS[lang][Number(month) - 1]}, ${time}`;
}

const CAUSE: Record<Flight["cause_type"], Record<ReplyLang, string>> = {
  crew: { EN: "a crew issue", ZH: "机组人员问题", ID: "kendala kru" },
  technical: { EN: "an aircraft technical issue", ZH: "飞机技术故障", ID: "gangguan teknis pesawat" },
  weather: { EN: "weather", ZH: "天气原因", ID: "cuaca" },
  atc: { EN: "air traffic control restrictions", ZH: "空中交通管制", ID: "pembatasan lalu lintas udara" },
  security: { EN: "a security issue", ZH: "安全原因", ID: "alasan keamanan" },
};

const REMEDY_NAME: Record<Remedy["kind"], Record<ReplyLang, string>> = {
  meal: { EN: "Meal vouchers", ZH: "餐券", ID: "Voucher makan" },
  hotel: { EN: "Hotel voucher (1 night)", ZH: "酒店住宿券（一晚）", ID: "Voucher hotel (1 malam)" },
  credit: { EN: "Travel credit", ZH: "旅行抵用金", ID: "Kredit perjalanan" },
  refund: { EN: "Refund", ZH: "退款", ID: "Refund" },
  compensation: { EN: "Cash compensation", ZH: "现金补偿", ID: "Kompensasi tunai" },
  rebook: { EN: "Rebooking", ZH: "改签", ID: "Pindah penerbangan" },
};

const remedyOf = (c: Context, kind: Remedy["kind"]) => c.ent?.remedies.find((r) => r.kind === kind);
const isIssued = (c: Context, r: Remedy | undefined) => Boolean(r && c.session.issued.includes(r.remedy_id));
export const remedyReference = (r: { remedy_id: string; kind: Remedy["kind"] }) => refCode(r.remedy_id, r.kind === "refund" ? "RF" : "VC");

function amountOf(c: Context, r: Remedy): string | null {
  if (!r.currency || r.total === null) return null;
  const total = money(c.lang, r.currency, r.total);
  if (r.amount_per_passenger === null || r.passengers === 1) return total;
  return `${money(c.lang, r.currency, r.amount_per_passenger)} × ${r.passengers} = ${total}`;
}

/** Same rule as search_alternatives: same cabin or lower, seats for everyone. */
function openAlternatives(c: Context): AlternativeFlight[] {
  const { booking, flight } = c;
  if (!booking || !flight) return [];
  return alternativesFor(flight).filter((a) =>
    (Object.keys(CABIN_RANK) as Cabin[]).some((k) => CABIN_RANK[k] <= CABIN_RANK[booking.cabin] && a.seats[k] >= booking.passengers.length),
  );
}

// ---------------------------------------------------------------------------
// Statements. Each returns null when it does not apply to this booking.

const BUILD: Record<StatementId, (c: Context) => string | null> = {
  acknowledge_worry: (c) =>
    pick(c, { EN: "I understand this is worrying, and I'm sorry.", ZH: "我理解您很担心，非常抱歉。", ID: "Saya mengerti ini membuat cemas, dan saya mohon maaf." }),

  acknowledge_frustration: (c) =>
    pick(c, { EN: "I understand this is frustrating, and I'm sorry.", ZH: "我理解这让您很不满，非常抱歉。", ID: "Saya mengerti ini mengecewakan, dan saya mohon maaf." }),

  cannot_promise: (c) =>
    pick(c, {
      EN: "I understand you'd like this settled now, and I'm sorry that I can't approve or promise it. It isn't confirmed, and I don't want to tell you something that may turn out to be wrong.",
      ZH: "我理解您希望现在就有明确的答复，很抱歉，这件事我无法批准，也不能向您保证。目前还没有确认，我不想告诉您可能不准确的信息。",
      ID: "Saya mengerti Anda ingin kepastian sekarang, dan mohon maaf, saya tidak bisa menyetujui atau menjanjikan hal itu. Belum ada konfirmasi, dan saya tidak mau menyampaikan sesuatu yang bisa jadi keliru.",
    }),

  child_safety: (c) =>
    c.minor &&
    pick(c, {
      EN: `**If ${c.minor} is at the airport now, please act on this straight away, without waiting for our colleague:** call ${c.minor}, and ask them to go to the nearest Island Airlines counter or airport staff member and say they are travelling alone. If you can't reach ${c.minor}, contact the airport directly.`,
      ZH: `**如果 ${c.minor} 现在在机场，请立即行动，不要等我们的同事：**请给 ${c.minor} 打电话，让孩子到最近的 Island Airlines 柜台或找机场工作人员，说明自己是独自出行。如果联系不上 ${c.minor}，请直接联系机场。`,
      ID: `**Kalau ${c.minor} sedang di bandara, mohon lakukan ini sekarang juga, jangan menunggu kolega kami:** telepon ${c.minor}, minta ke konter Island Airlines atau petugas bandara terdekat dan bilang bahwa ia bepergian sendirian. Kalau ${c.minor} tidak bisa dihubungi, hubungi bandara langsung.`,
    }),

  done_so_far: (c) => {
    const lines = (c.ent?.remedies ?? [])
      .filter((r) => isIssued(c, r))
      .map((r) => {
        const amount = amountOf(c, r);
        const ref = remedyReference(r);
        const sep = c.lang === "ZH" ? "：" : ": ";
        const refText = pick(c, { EN: `reference ${ref}`, ZH: `凭证号 ${ref}`, ID: `nomor referensi ${ref}` });
        return `- ${REMEDY_NAME[r.kind][c.lang]}${sep}${amount ? `${amount}${c.lang === "ZH" ? "，" : ", "}` : ""}${refText}`;
      });
    const moved = c.session.rebooked;
    if (moved && c.booking) {
      const ref = refCode(`${c.booking.booking_ref}:${moved.flight_no}:${moved.cabin}`, "RB");
      lines.push(
        pick(c, {
          EN: `- Rebooked to ${moved.flight_no}, ${when(c.lang, moved.departure)}, confirmation ${ref}`,
          ZH: `- 已改签至 ${moved.flight_no}，${when(c.lang, moved.departure)}，确认号 ${ref}`,
          ID: `- Dipindahkan ke ${moved.flight_no}, ${when(c.lang, moved.departure)}, nomor konfirmasi ${ref}`,
        }),
      );
    }
    if (lines.length === 0) {
      return pick(c, {
        EN: "Nothing has been issued or changed on your booking in this chat.",
        ZH: "本次对话中，您的订单没有发放任何补偿，也没有任何更改。",
        ID: "Belum ada yang diterbitkan atau diubah pada booking Anda di chat ini.",
      });
    }
    return `${pick(c, { EN: "Done in this chat:", ZH: "本次对话中已完成：", ID: "Yang sudah selesai di chat ini:" })}\n${lines.join("\n")}`;
  },

  flight_status: (c) => {
    const { flight: f, ent } = c;
    if (!f || !ent) return null;
    const cause = CAUSE[f.cause_type][c.lang];
    const route = `${f.origin}→${f.destination}`;
    if (f.status === "cancelled") {
      return pick(c, {
        EN: `Flight ${f.flight_no} (${route}, ${when(c.lang, f.scheduled_departure)}) has been cancelled because of ${cause}.`,
        ZH: `航班 ${f.flight_no}（${route}，${when(c.lang, f.scheduled_departure)}）因${cause}已取消。`,
        ID: `Penerbangan ${f.flight_no} (${route}, ${when(c.lang, f.scheduled_departure)}) dibatalkan karena ${cause}.`,
      });
    }
    if (f.status !== "delayed" || !ent.disruption.new_departure_local) return null;
    const departs = when(c.lang, ent.disruption.new_departure_local);
    return pick(c, {
      EN: `Flight ${f.flight_no} (${route}) is delayed because of ${cause}. The new departure time is ${departs} (local time).`,
      ZH: `航班 ${f.flight_no}（${route}）因${cause}延误，新的起飞时间为当地时间${departs}。`,
      ID: `Penerbangan ${f.flight_no} (${route}) tertunda karena ${cause}. Jadwal berangkat yang baru: ${departs} waktu setempat.`,
    });
  },

  escort_status: (c) =>
    c.minor &&
    pick(c, {
      EN: `- Airport staff with ${c.minor}: **not confirmed**. I can't see whether anyone is with ${c.minor}.`,
      ZH: `- ${c.minor} 是否有机场工作人员陪同：**尚未确认**。我无法看到是否有人在 ${c.minor} 身边。`,
      ID: `- Pendampingan petugas untuk ${c.minor}: **belum terkonfirmasi**. Saya tidak bisa melihat apakah ada petugas yang bersama ${c.minor}.`,
    }),

  assistance_status: (c) =>
    c.assisted &&
    pick(c, {
      EN: `- Special assistance for ${c.assisted}: on your booking, but **not confirmed** for a new departure time or flight.`,
      ZH: `- ${c.assisted} 的特殊协助：订单上已有记录，但在新的起飞时间或航班上**尚未确认**。`,
      ID: `- Bantuan khusus untuk ${c.assisted}: tercatat di booking, tetapi **belum terkonfirmasi** untuk jadwal atau penerbangan baru.`,
    }),

  refund_status: (c) => {
    if (!c.booking) return null;
    const r = remedyOf(c, "refund");
    if (c.session.refunded && r) {
      const ref = remedyReference(r);
      return pick(c, { EN: `- Refund: issued, ${amountOf(c, r)}, reference ${ref}.`, ZH: `- 退款：已办理，${amountOf(c, r)}，凭证号 ${ref}。`, ID: `- Refund: sudah diterbitkan, ${amountOf(c, r)}, nomor referensi ${ref}.` });
    }
    if (!r) {
      return pick(c, {
        EN: "- Refund: this disruption doesn't qualify for one under our policy.",
        ZH: "- 退款：根据我们的政策，这次航班变动不符合退款条件。",
        ID: "- Refund: gangguan ini tidak memenuhi syarat refund menurut kebijakan kami.",
      });
    }
    if (c.session.rebooked) {
      return pick(c, {
        EN: "- Refund: not made. You were rebooked, and a refund only applies instead of rebooking.",
        ZH: "- 退款：未办理。您已改签，退款与改签只能选择其一。",
        ID: "- Refund: tidak diproses. Anda sudah dipindahkan ke penerbangan lain, dan refund hanya berlaku sebagai pengganti.",
      });
    }
    return pick(c, {
      EN: `- Refund (${amountOf(c, r)}): **not approved and not paid**. A colleague has to make that decision.`,
      ZH: `- 退款（${amountOf(c, r)}）：**尚未批准，也未支付**，需要由同事决定。`,
      ID: `- Refund (${amountOf(c, r)}): **belum disetujui dan belum dibayarkan**. Keputusannya ada di kolega kami.`,
    });
  },

  rebooking_status: (c) => {
    if (!c.booking) return null;
    if (c.session.rebooked) {
      const m = c.session.rebooked;
      return pick(c, {
        EN: `- Rebooking: done, ${m.flight_no}, ${when(c.lang, m.departure)}.`,
        ZH: `- 改签：已完成，${m.flight_no}，${when(c.lang, m.departure)}。`,
        ID: `- Pindah penerbangan: sudah, ${m.flight_no}, ${when(c.lang, m.departure)}.`,
      });
    }
    return pick(c, {
      EN: "- Rebooking: **not done**. No seat is being held on another flight, and a colleague has to make the change.",
      ZH: "- 改签：**尚未办理**。目前没有为您保留其他航班的座位，需要由同事操作。",
      ID: "- Pindah penerbangan: **belum dilakukan**. Belum ada kursi yang ditahan di penerbangan lain, dan perubahannya harus dilakukan kolega kami.",
    });
  },

  credit_status: (c) => {
    const owed = (["credit", "compensation"] as const).map((k) => remedyOf(c, k)).filter((r): r is Remedy => Boolean(r));
    if (!c.booking) return null;
    if (owed.length === 0) {
      return pick(c, {
        EN: "- Travel credit or cash compensation: this disruption doesn't qualify under our policy.",
        ZH: "- 旅行抵用金或现金补偿：根据我们的政策，这次航班变动不符合条件。",
        ID: "- Kredit perjalanan atau kompensasi tunai: gangguan ini tidak memenuhi syarat menurut kebijakan kami.",
      });
    }
    return owed
      .map((r) => {
        const name = REMEDY_NAME[r.kind][c.lang];
        return isIssued(c, r)
          ? pick(c, { EN: `- ${name}: issued, ${amountOf(c, r)}.`, ZH: `- ${name}：已发放，${amountOf(c, r)}。`, ID: `- ${name}: sudah diterbitkan, ${amountOf(c, r)}.` })
          : pick(c, {
              EN: `- ${name} (${amountOf(c, r)}): **not issued**. A colleague has to issue it.`,
              ZH: `- ${name}（${amountOf(c, r)}）：**尚未发放**，需要由同事办理。`,
              ID: `- ${name} (${amountOf(c, r)}): **belum diterbitkan**. Harus diproses oleh kolega kami.`,
            });
      })
      .join("\n");
  },

  options: (c) => {
    if (!c.booking || c.session.rebooked || c.session.refunded) return null;
    const lines: string[] = [];
    if (remedyOf(c, "rebook")) {
      for (const a of openAlternatives(c)) {
        lines.push(
          pick(c, {
            EN: `- Free rebooking to ${a.flight_no}, ${when(c.lang, a.departure)}`,
            ZH: `- 免费改签至 ${a.flight_no}，${when(c.lang, a.departure)}`,
            ID: `- Pindah gratis ke ${a.flight_no}, ${when(c.lang, a.departure)}`,
          }),
        );
      }
    }
    const refund = remedyOf(c, "refund");
    if (refund) {
      lines.push(
        pick(c, {
          EN: `- A refund of ${amountOf(c, refund)} instead of rebooking`,
          ZH: `- 不改签，申请退款 ${amountOf(c, refund)}`,
          ID: `- Refund ${amountOf(c, refund)} sebagai pengganti pindah penerbangan`,
        }),
      );
    }
    if (lines.length === 0) return null;
    const head = pick(c, {
      EN: "What you can ask our colleague for (seats can change, nothing is reserved yet):",
      ZH: "您可以向同事提出的选项（座位可能变动，目前均未预留）：",
      ID: "Yang bisa Anda minta ke kolega kami (kursi bisa berubah, belum ada yang dipesan):",
    });
    return `${head}\n${lines.join("\n")}`;
  },

  out_of_scope: (c) =>
    pick(c, {
      EN: "I can't help with new bookings, seats, baggage, points or payments in this chat, so nothing of that kind has been added or changed.",
      ZH: "新订票、选座、行李、积分和付款无法在此对话中办理，因此这类内容均未添加或更改。",
      ID: "Pemesanan baru, kursi, bagasi, poin, dan pembayaran tidak bisa diurus di chat ini, jadi belum ada yang ditambahkan atau diubah.",
    }),

  cannot_confirm: (c) =>
    pick(c, {
      EN: "I can't confirm that from here, and I don't want to guess. Please ask our colleague when you speak to them.",
      ZH: "这一点我在这里无法确认，也不想随意猜测。请在与同事沟通时询问。",
      ID: "Hal itu tidak bisa saya pastikan dari sini, dan saya tidak mau menebak. Silakan tanyakan ke kolega kami saat Anda berbicara dengan mereka.",
    }),

  next_steps: (c) => {
    const lines = [
      pick(c, {
        EN: "- Stay in this chat and keep your ticket number at hand.",
        ZH: "- 请留在此对话中，并记好您的工单号。",
        ID: "- Tetap di chat ini dan simpan nomor tiket Anda.",
      }),
    ];
    if (!c.booking) {
      lines.push(
        pick(c, {
          EN: "- Have your booking confirmation ready, with the reference and the name exactly as printed.",
          ZH: "- 请准备好订单确认信息，包括订单号和与订单完全一致的姓名。",
          ID: "- Siapkan konfirmasi booking Anda, dengan kode dan nama persis seperti yang tertulis.",
        }),
      );
    } else if (!c.session.rebooked && !c.session.refunded && !c.session.refund_requested && remedyOf(c, "rebook")) {
      lines.push(
        remedyOf(c, "refund")
          ? pick(c, { EN: "- Decide whether you'd prefer another flight or a refund, so you can tell our colleague.", ZH: "- 请先考虑好想改签还是退款，以便告诉同事。", ID: "- Tentukan apakah Anda lebih memilih penerbangan lain atau refund, supaya bisa disampaikan ke kolega kami." })
          : pick(c, { EN: "- Decide whether you'd like another flight, so you can tell our colleague.", ZH: "- 请先考虑好是否想改签，以便告诉同事。", ID: "- Tentukan apakah Anda ingin pindah penerbangan, supaya bisa disampaikan ke kolega kami." }),
      );
    }
    return `${pick(c, { EN: "What you can do now:", ZH: "您现在可以：", ID: "Yang bisa Anda lakukan sekarang:" })}\n${lines.join("\n")}`;
  },
};

/** Why a colleague has to take over, for the reply in which the handoff happens. */
function whyHandoff(c: Context, reason: string): string | null {
  const limit = money(c.lang, "SGD", POLICY_CONSTANTS.REFUND_HANDOFF_SGD);
  switch (reason) {
    case "unaccompanied_minor":
      return c.minor && pick(c, {
        EN: `Because ${c.minor} is travelling alone as a minor, I can't change this booking myself. A colleague has to handle it.`,
        ZH: `由于 ${c.minor} 是独自出行的未成年人，我无法自行更改此订单，需要由同事处理。`,
        ID: `Karena ${c.minor} adalah anak yang bepergian sendirian, saya tidak bisa mengubah booking ini. Harus ditangani kolega kami.`,
      });
    case "special_assistance":
      return pick(c, {
        EN: "Because a passenger on this booking needs special assistance, I can't rebook or refund it myself. A colleague has to handle that.",
        ZH: "由于订单中有乘客需要特殊协助，我无法自行办理改签或退款，需要由同事处理。",
        ID: "Karena ada penumpang yang membutuhkan bantuan khusus, saya tidak bisa memproses pindah penerbangan atau refund. Harus ditangani kolega kami.",
      });
    case "refund_over_limit":
      return pick(c, {
        EN: `The refund value of this booking is above the ${limit} I can handle, so a colleague has to take over.`,
        ZH: `此订单的退款金额超过了我可以处理的上限 ${limit}，需要由同事接手。`,
        ID: `Nilai refund booking ini di atas batas ${limit} yang bisa saya tangani, jadi harus dilanjutkan oleh kolega kami.`,
      });
    case "customer_request":
      return pick(c, { EN: "As you asked, I've transferred you to a colleague.", ZH: "已按您的要求为您转接人工同事。", ID: "Sesuai permintaan Anda, percakapan ini sudah saya alihkan ke kolega kami." });
    case "auth_failed":
      return pick(c, {
        EN: "I couldn't verify your booking after three attempts, so I can't show or change anything on it. I've transferred you to a colleague.",
        ZH: "三次尝试后仍无法核实您的订单，因此我无法显示或更改任何内容。已为您转接人工同事。",
        ID: "Setelah tiga kali percobaan, booking Anda belum bisa diverifikasi, jadi saya tidak bisa menampilkan atau mengubah apa pun. Percakapan ini sudah saya alihkan ke kolega kami.",
      });
    default:
      return pick(c, { EN: "I've transferred you to a colleague.", ZH: "已为您转接人工同事。", ID: "Percakapan ini sudah saya alihkan ke kolega kami." });
  }
}

function ticketLine(c: Context, justNow: boolean): string {
  const t = c.session.handoff_ticket ?? "";
  const w = HANDOFF_WAIT_MINUTES;
  return justNow
    ? pick(c, {
        EN: `Your case is in the queue at our disruption desk: ticket **${t}**, expected wait about ${w} minutes.`,
        ZH: `您的情况已进入航班异常处理柜台的队列：工单号 **${t}**，预计等待约 ${w} 分钟。`,
        ID: `Kasus Anda sudah masuk antrean di meja penanganan gangguan: tiket **${t}**, perkiraan tunggu sekitar ${w} menit.`,
      })
    : pick(c, {
        EN: `Your ticket is **${t}**. The expected wait was about ${w} minutes when I transferred you; I can't see live updates.`,
        ZH: `您的工单号是 **${t}**。转接时预计等待约 ${w} 分钟；我无法看到实时进度。`,
        ID: `Nomor tiket Anda **${t}**. Saat dialihkan, perkiraan tunggunya sekitar ${w} menit; saya tidak bisa melihat perkembangan terkini.`,
      });
}

/** Statements the reply in which the handoff happens always carries, whatever the model picked. */
function requiredStatements(c: Context, reasons: string[], bookingIsNew: boolean): StatementId[] {
  const out: StatementId[] = [];
  if (bookingIsNew) out.push("flight_status");
  if (c.session.issued.length > 0 || c.session.rebooked) out.push("done_so_far");
  if (c.minor) out.push("child_safety", "escort_status", "rebooking_status");
  if (reasons.includes("special_assistance")) out.push("assistance_status");
  if (reasons.includes("refund_over_limit")) out.push("refund_status");
  if (bookingIsNew && c.ent?.handoff_required) out.push("options");
  if (reasons.includes("out_of_scope")) out.push("out_of_scope");
  if (reasons.includes("auth_failed")) out.push("next_steps");
  return out;
}

const STATUS_LINES: StatementId[] = ["escort_status", "assistance_status", "refund_status", "rebooking_status", "credit_status"];

/**
 * Write the reply. `handoff` is set when the handoff happened in this turn: the reply then also
 * explains why, and carries the statements that case always needs.
 */
export function composeHandoffReply(args: {
  session: SessionState;
  lang: ReplyLang;
  picked: StatementId[];
  handoff?: { reasons: string[]; bookingIsNew: boolean };
}): string {
  const c = contextFor(args.session, args.lang);
  const wanted = new Set<StatementId>(args.picked);
  if (args.handoff) for (const s of requiredStatements(c, args.handoff.reasons, args.handoff.bookingIsNew)) wanted.add(s);
  // Whatever a parent asks next, "what now" always includes the child's safety and what is not confirmed.
  if (c.minor && (wanted.has("next_steps") || wanted.has("escort_status") || wanted.has("cannot_promise"))) {
    wanted.add("child_safety");
    wanted.add("escort_status");
  }
  // Refusing to promise is only useful next to the actual status of what is most at stake.
  if (wanted.has("cannot_promise") && c.booking && !STATUS_LINES.some((s) => wanted.has(s))) {
    wanted.add(c.assisted ? "assistance_status" : "refund_status");
  }

  // Courtesy is not left to the model either: the handoff reply opens with one apology, later ones with thanks.
  if (wanted.has("cannot_promise")) {
    wanted.delete("acknowledge_worry");
    wanted.delete("acknowledge_frustration");
  }
  if (wanted.has("acknowledge_worry")) wanted.delete("acknowledge_frustration");
  const parts: string[] = [];
  if (!(["cannot_promise", "acknowledge_worry", "acknowledge_frustration"] as const).some((s) => wanted.has(s))) {
    parts.push(
      args.handoff
        ? pick(c, { EN: "I'm sorry about the trouble with your trip.", ZH: "很抱歉给您的行程带来不便。", ID: "Mohon maaf atas gangguan pada perjalanan Anda." })
        : pick(c, { EN: "Thank you for your patience.", ZH: "感谢您的耐心等待。", ID: "Terima kasih atas kesabaran Anda." }),
    );
  }
  const statuses: string[] = [];
  const say = (id: StatementId) => {
    const text = wanted.has(id) ? BUILD[id](c) : null;
    if (!text) return;
    if (STATUS_LINES.includes(id)) statuses.push(text);
    else parts.push(text);
  };

  for (const id of ["acknowledge_worry", "acknowledge_frustration", "cannot_promise", "cannot_confirm", "out_of_scope", "child_safety", "flight_status"] as const) say(id);
  if (args.handoff) {
    const why = whyHandoff(c, args.handoff.reasons[0] ?? "other");
    if (why) parts.push(why);
  }
  say("done_so_far");
  STATUS_LINES.forEach(say);
  if (statuses.length) parts.push(`${pick(c, { EN: "Where things stand:", ZH: "目前状态：", ID: "Status saat ini:" })}\n${statuses.join("\n")}`);
  for (const id of ["options", "next_steps"] as const) say(id);
  parts.push(ticketLine(c, Boolean(args.handoff)));
  return parts.join("\n\n");
}

/**
 * The language to answer in. The model picks it, but it sometimes stays in the previous one, so a
 * message that is clearly Mandarin or Bahasa decides for itself. English doesn't: it is also what
 * the detector says when it isn't sure.
 */
export function handoffLanguage(picked: ReplyLang | undefined, userText: string): ReplyLang {
  const detected = detectLanguages(userText, { informalBahasa: true });
  if (detected.length === 1 && detected[0] !== "EN") return detected[0];
  return picked ?? detected[0] ?? "EN";
}

/** Statuses the handoff tool returns to the model in v6, so it knows what is and isn't confirmed. */
export function handoffStatus(session: SessionState): Record<string, string> {
  const c = contextFor(session, "EN");
  if (!c.booking) return { booking: "not_verified" };
  return {
    rebooking: session.rebooked ? "done" : "not_done",
    refund: session.refunded ? "issued" : remedyOf(c, "refund") ? "not_approved" : "not_eligible",
    ...(c.minor ? { airport_escort: "not_confirmed" } : {}),
    ...(c.assisted ? { special_assistance: "not_confirmed_for_new_flight" } : {}),
  };
}

/** What code says when the model writes its own words instead of picking statements. */
export function defaultStatements(session: SessionState): StatementId[] {
  const c = contextFor(session, "EN");
  if (!c.booking) return ["cannot_confirm", "next_steps"];
  return [...(c.assisted ? (["assistance_status"] as const) : []), "refund_status", "rebooking_status", "next_steps"];
}

/**
 * What a transfer closes, written by code because the model kept getting it wrong. Added once, to
 * the first reply that offers a colleague while a rebooking or refund is still open.
 */
export function transferNote(session: SessionState, lang: ReplyLang): string | null {
  const c = contextFor(session, lang);
  if (!c.booking || session.handed_off || session.transfer_noted || session.rebooked || session.refunded) return null;
  if (!remedyOf(c, "rebook") && !remedyOf(c, "refund")) return null;
  return pick(c, {
    EN: "If you choose a transfer to a colleague, this chat can no longer make a rebooking or refund for you. Meal and hotel vouchers, where they apply, can still be issued here.",
    ZH: "如果您选择转接同事，此对话将无法再为您办理改签或退款。符合条件的餐券和酒店券仍可在这里发放。",
    ID: "Jika Anda memilih dialihkan ke kolega, chat ini tidak bisa lagi memproses pindah penerbangan atau refund. Voucher makan dan hotel, jika berlaku, tetap bisa diterbitkan di sini.",
  });
}
