import { describe, expect, it } from "vitest";
import { BUTTON_FONTS, fontText } from "@/lib/bot-fonts";

describe("bot button styles", () => {
  it("draws the owner's four example styles", () => {
    expect(fontText("Product 1", "bold_small_caps")).toBe("𝐏ʀᴏᴅᴜᴄᴛ 𝟏");
    expect(fontText("Product 1", "sans_bold_caps")).toBe("𝗣𝗥𝗢𝗗𝗨𝗖𝗧 𝟭");
    expect(fontText("Product 1", "bold_italic")).toBe("𝑷𝒓𝒐𝒅𝒖𝒄𝒕 𝟏");
    expect(fontText("Product 1", "sans_bold_italic_caps")).toBe("𝙋𝙍𝙊𝘿𝙐𝘾𝙏 𝟭");
  });
  it("draws the other styles and leaves an unknown or normal style as typed", () => {
    expect(fontText("Product 1", "bold")).toBe("𝐏𝐫𝐨𝐝𝐮𝐜𝐭 𝟏");
    expect(fontText("Product 1", "sans_bold")).toBe("𝗣𝗿𝗼𝗱𝘂𝗰𝘁 𝟭");
    expect(fontText("Product 1", "small_caps")).toBe("ᴘʀᴏᴅᴜᴄᴛ 1");
    expect(fontText("Product 1", "mono")).toBe("𝙿𝚛𝚘𝚍𝚞𝚌𝚝 𝟷");
    expect(fontText("Product 1", "none")).toBe("Product 1");
    expect(fontText("Product 1", "comic")).toBe("Product 1");
    expect(fontText("Product 1", undefined)).toBe("Product 1");
  });
  it("changes only English letters and numbers", () => {
    expect(fontText("🛍️ Shop Now ↗", "bold_small_caps")).toBe("🛍️ 𝐒ʜᴏᴘ 𝐍ᴏᴡ ↗");
    expect(fontText("1️⃣ ₹50", "sans_bold_caps")).toBe("1️⃣ ₹𝟱𝟬");
    expect(fontText("चाबी Key", "bold")).toBe("चाबी 𝐊𝐞𝐲");
  });
  it("offers the same styles as the server (server/src/bot/fonts.js)", () => {
    expect(BUTTON_FONTS.map((f) => f.id)).toEqual(["none", "bold_small_caps", "sans_bold_caps", "bold_italic", "sans_bold_italic_caps", "bold", "sans_bold", "small_caps", "mono"]);
  });
});
