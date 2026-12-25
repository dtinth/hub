const PROBLEMS: Record<string, string> = {
  expired: "That sign-in took too long, or it was opened twice. Try once more.",
  failed: "GitHub didn't finish the sign-in. Try once more.",
  refused: "This hub belongs to somebody else, so that account can't use it.",
};

export function SignIn() {
  const problem = PROBLEMS[new URLSearchParams(location.search).get("sign_in") ?? ""];
  const next = encodeURIComponent(location.pathname);
  return (
    <main className="blank">
      <img src="/icon.svg" alt="" width="64" height="64" />
      <h1>hub</h1>
      <p>One place to talk with your agents.</p>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <a className="button primary" href={`/auth/login?next=${next}`}>
        Sign in with GitHub
      </a>
    </main>
  );
}
