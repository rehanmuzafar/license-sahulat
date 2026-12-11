import { Backdrop, type BackdropProps } from "./components/Backdrop";
import { Header } from "./components/Header";
import { Link, usePath } from "./lib/router";
import { Admin } from "./pages/Admin";
import { Chat } from "./pages/Chat";
import { Lab } from "./pages/Lab";
import { LANDING_SCENES, LANDING_WORDS, Landing } from "./pages/Landing";
import { Security } from "./pages/Security";

// One scene for the whole app; each page only changes what it shows.
const SCENES: Record<string, BackdropProps> = {
  "/": { mode: "scroll", words: LANDING_WORDS, scenes: LANDING_SCENES },
  // On wide screens the chat panel sits left and the skull watches from the right.
  "/chat": { mode: "ambient", words: ["ASK"], scenes: ["wall"], anchor: [1.9, -0.1, 0] },
  "/lab": { mode: "ambient", words: ["LAB"], scenes: ["seats"], skull: false },
  "/security": { mode: "ambient", words: ["SECURE"], scenes: ["network"], skull: false },
  "/admin": { mode: "ambient", words: ["ADMIN"], scenes: ["network"], skull: false },
};

export function App() {
  const path = usePath().replace(/\/+$/, "") || "/";
  const scene = SCENES[path] ?? { mode: "ambient", words: ["404"], scenes: ["wall"] };

  return (
    <>
      <Backdrop {...scene} />
      {path === "/" ? (
        <Landing path={path} />
      ) : (
        <>
          <Header path={path} />
          {path === "/chat" && <Chat />}
          {path === "/lab" && <Lab />}
          {path === "/security" && <Security />}
          {path === "/admin" && <Admin />}
          {!(path in SCENES) && (
            <main className="grid min-h-dvh place-items-center px-6 text-center">
              <div className="glass rounded-panel p-8">
                <p className="font-display text-h1 font-extrabold font-stretch-expanded">Not found</p>
                <Link to="/" className="mt-4 inline-block text-signal underline">
                  Back to the start
                </Link>
              </div>
            </main>
          )}
        </>
      )}
    </>
  );
}
