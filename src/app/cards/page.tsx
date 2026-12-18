import { redirect } from "next/navigation";

// Cards moved to the home page; older links and bookmarks still land here.
export default function CardsPage() {
  redirect("/");
}
