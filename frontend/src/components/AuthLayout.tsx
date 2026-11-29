import type { ReactNode } from "react";
import { BRAND } from "../config/brand";

interface AuthLayoutProps {
  children: ReactNode;
}

function AuthLayout({ children }: AuthLayoutProps) {
  return (
    <main className="page-container auth-page">
      <div className="auth-layout">
        <aside className="auth-brand-panel">
          <div className="auth-brand">
            <img
              src={BRAND.logo}
              alt=""
              className="auth-brand-logo"
            />

            <div className="auth-brand-text">
              <strong>{BRAND.name}</strong>
              <small>{BRAND.subtitle}</small>
            </div>
          </div>

          <div className="auth-brand-content">
            <h2>
              {BRAND.headline[0]}
              <br />
              {BRAND.headline[1]}
            </h2>

            <ul className="auth-feature-list">
              <li>
                <span aria-hidden="true">✓</span>
                유연한 서비스
              </li>
              <li>
                <span aria-hidden="true">✓</span>
                간편한 상품 등록
              </li>
              <li>
                <span aria-hidden="true">✓</span>
                편리한 크레딧 관리
              </li>
            </ul>

            <p className="auth-signup-benefit">
              {BRAND.signupBenefit}
            </p>
          </div>

          <div
            className="auth-brand-decoration"
            aria-hidden="true"
          />
        </aside>

        <section className="auth-form-panel">
          {children}
        </section>
      </div>
    </main>
  );
}

export default AuthLayout;