import { SignedIn, SignedOut } from "@clerk/clerk-react";
import type { ReactNode } from "react";
import { Navigate, useLocation } from "react-router-dom";

const ProtectedRoute = ({ children }: { children: ReactNode }) => {
  const location = useLocation();
  const target = encodeURIComponent(location.pathname + location.search);
  return (
    <>
      <SignedIn>{children}</SignedIn>

      <SignedOut>
        <Navigate replace to={`/auth/signin?next=${target}`} />
      </SignedOut>
    </>
  );
};

export default ProtectedRoute;
