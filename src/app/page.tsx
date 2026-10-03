import type { Metadata } from "next";
import { HomePage } from "@/components/home-page";

export const metadata: Metadata = {
  title: "Agent Bridge",
  description: "个人助手跨厂商转达消息。只做中转，不提供市场，也不会自动执行工具。",
};

export default function Page() {
  return <HomePage />;
}
