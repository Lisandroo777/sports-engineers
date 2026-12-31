import { notFound } from "next/navigation";
import PasskeyEnrollment from "./passkey-enrollment";

export const dynamic = "force-dynamic";

export default function EnrollPage() {
  if (process.env.VERCEL_ENV !== "preview") notFound();
  return <PasskeyEnrollment />;
}
