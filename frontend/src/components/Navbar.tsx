import { useEffect, useState } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { BRAND } from "../config/brand";

function hasValidToken() {
  const token = localStorage.getItem("accessToken");
  const expiresAt = localStorage.getItem("expiresAt");

  if (!token || !expiresAt) {
    return false;
  }

  // 엔진의 expiresAt은 마감 시각 등과 같은 한국 시각이고 시간대 표시가 없다. Date.parse는 시간대 표시가 없는
  // 날짜-시각 문자열을 브라우저 로컬 시각으로 읽으므로 그대로 넘긴다 (예전에는 "Z"를 붙여 UTC로 읽었다).
  const expirationTime = Date.parse(expiresAt);

  if (!Number.isFinite(expirationTime) || Date.now() >= expirationTime) {
    localStorage.removeItem("accessToken");
    localStorage.removeItem("expiresAt");
    return false;
  }

  return true;
}

function Navbar() {
  const navigate = useNavigate();

  const [isLoggedIn, setIsLoggedIn] = useState(hasValidToken);

  const [username, setUsername] = useState(
    () => localStorage.getItem("username") || ""
  );

  useEffect(() => {
    const updateAuthState = () => {
      setIsLoggedIn(hasValidToken());
      setUsername(localStorage.getItem("username") || "");
    };

    window.addEventListener("auth-change", updateAuthState);

    return () => {
      window.removeEventListener("auth-change", updateAuthState);
    };
  }, []);

  useEffect(() => {
    if (!isLoggedIn) {
      return;
    }

    const expiresAt = localStorage.getItem("expiresAt");
    const expirationTime = Date.parse(expiresAt ?? "");
    const remainingTime = expirationTime - Date.now();

    if (!Number.isFinite(remainingTime) || remainingTime <= 0) {
      localStorage.removeItem("accessToken");
      localStorage.removeItem("expiresAt");
      window.dispatchEvent(new Event("auth-change"));
      return;
    }

    const timer = window.setTimeout(() => {
      localStorage.removeItem("accessToken");
      localStorage.removeItem("expiresAt");
      window.dispatchEvent(new Event("auth-change"));
    }, Math.min(remainingTime, 2_147_483_647));

    return () => window.clearTimeout(timer);
  }, [isLoggedIn]);

  const handleLogout = () => {
    localStorage.removeItem("accessToken");
    localStorage.removeItem("username");
    localStorage.removeItem("expiresAt");
    setIsLoggedIn(false);
    setUsername("");
    window.dispatchEvent(new Event("auth-change"));
    navigate("/login");
  };

  return (
    <nav className="navbar" aria-label="주 메뉴">
      <div className="navbar-inner">
        <Link to="/" className="navbar-logo">
          <img
            src={BRAND.logo}
            alt=""
            className="navbar-brand-icon"
          />
          <span className="navbar-brand-text">
            <strong>{BRAND.name}</strong>
            <small>{BRAND.subtitle}</small>
          </span>
        </Link>

        <div className="navbar-menu">
          <NavLink to="/" end>
            상품 목록
          </NavLink>
          <NavLink to="/products/new">
            상품 등록
          </NavLink>
          <NavLink to="/mypage">
            마이페이지
          </NavLink>
        </div>

        <div className="navbar-auth">
          {isLoggedIn ? (
            <>
              {username && (
                <span className="navbar-username">
                  {username}님
                </span>
              )}
              <button
                type="button"
                className="navbar-logout"
                onClick={handleLogout}
              >
                로그아웃
              </button>
            </>
          ) : (
            <>
              <NavLink to="/login" className="navbar-login" end>
                로그인
              </NavLink>
              <NavLink to="/signup" className="navbar-signup" end>
                회원가입
              </NavLink>
            </>
          )}
        </div>
      </div>
    </nav>
  );
}

export default Navbar;