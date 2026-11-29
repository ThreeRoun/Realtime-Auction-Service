import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { signup } from "../api/auth";
import AuthLayout from "../components/AuthLayout";

function Signup() {
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const navigate = useNavigate();

  const handleSubmit = async (
    event: React.FormEvent<HTMLFormElement>
  ) => {
    event.preventDefault();

    if (isSubmitting) return;

    setErrorMessage("");

    if (password !== confirmPassword) {
      setErrorMessage("비밀번호가 일치하지 않습니다.");
      return;
    }

    if (password.length < 4) {
      setErrorMessage("비밀번호는 4자 이상이어야 합니다.");
      return;
    }

    setIsSubmitting(true);

    try {
      await signup({
        username: username.trim(),
        email: email.trim(),
        password,
      });

      navigate("/login");
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "회원가입에 실패했습니다."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <AuthLayout>
      <div className="auth-form-header">
        <h1>회원가입</h1>
      </div>

      <form className="auth-form" onSubmit={handleSubmit}>
        <div className="auth-field">
          <label htmlFor="signup-username">사용자 이름</label>
          <input
            id="signup-username"
            type="text"
            placeholder="사용자 이름을 입력하세요"
            autoComplete="username"
            maxLength={50}
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            required
          />
        </div>

        <div className="auth-field">
          <label htmlFor="signup-email">이메일</label>
          <input
            id="signup-email"
            type="email"
            placeholder="example@email.com"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
          />
        </div>

        <div className="auth-field">
          <label htmlFor="signup-password">비밀번호</label>
          <input
            id="signup-password"
            type="password"
            placeholder="비밀번호를 입력하세요"
            autoComplete="new-password"
            minLength={4}
            aria-describedby="signup-password-hint"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            required
          />

          <small
            id="signup-password-hint"
            className="auth-field-hint"
          >
            비밀번호는 4자 이상이어야 합니다.
          </small>
        </div>

        <div className="auth-field">
          <label htmlFor="signup-confirm-password">
            비밀번호 확인
          </label>
          <input
            id="signup-confirm-password"
            type="password"
            placeholder="비밀번호를 다시 입력하세요"
            autoComplete="new-password"
            value={confirmPassword}
            onChange={(event) =>
              setConfirmPassword(event.target.value)
            }
            required
          />
        </div>

        {errorMessage && (
          <p className="auth-error" role="alert">
            {errorMessage}
          </p>
        )}

        <button
          className="auth-submit"
          type="submit"
          disabled={isSubmitting}
        >
          {isSubmitting ? "가입 중..." : "회원가입"}
        </button>
      </form>

      <p className="auth-switch">
        이미 계정이 있나요?{" "}
        <Link to="/login">로그인</Link>
      </p>
    </AuthLayout>
  );
}

export default Signup;