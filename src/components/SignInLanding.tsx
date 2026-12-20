import React from "react";
import { Landing } from "../landing/Landing";

interface SignInLandingProps {
  onLogin: () => void;
  isLoggingIn: boolean;
  authError: string | null;
}

/** Public homepage shown to signed-out visitors. */
export const SignInLanding: React.FC<SignInLandingProps> = (props) => <Landing {...props} />;
