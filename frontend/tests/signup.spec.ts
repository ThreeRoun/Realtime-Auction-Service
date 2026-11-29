import { test, expect, type Page } from "@playwright/test";

async function fillSignupForm(
  page: Page,
  confirmPassword = "test-password"
) {
  await page.getByLabel("사용자 이름", {
    exact: true,
  }).fill("new-test-user");

  await page.getByLabel("이메일", {
    exact: true,
  }).fill("new-test@example.com");

  await page.getByLabel("비밀번호", {
    exact: true,
  }).fill("test-password");

  await page.getByLabel("비밀번호 확인", {
    exact: true,
  }).fill(confirmPassword);
}

test("회원가입 성공 시 로그인 페이지로 이동한다", async ({ page }) => {
  await page.route("**/api/users", async (route) => {
    expect(route.request().method()).toBe("POST");

    expect(route.request().postDataJSON()).toEqual({
      username: "new-test-user",
      email: "new-test@example.com",
      password: "test-password",
    });

    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        id: "new-user-id",
        username: "new-test-user",
        email: "new-test@example.com",
        credit: 0,
        createdAt: new Date().toISOString(),
      }),
    });
  });

  await page.goto("http://localhost:5173/signup");

  await fillSignupForm(page);

  await page.getByRole("button", {
    name: "회원가입",
    exact: true,
  }).click();

  await expect(page).toHaveURL(
    "http://localhost:5173/login"
  );

  await expect(
    page.getByRole("heading", {
      name: "로그인",
      exact: true,
    })
  ).toBeVisible();
});

test("비밀번호가 일치하지 않으면 API 요청 없이 오류를 표시한다", async ({ page }) => {
  let requestCount = 0;

  await page.route("**/api/users", async (route) => {
    requestCount += 1;
    await route.abort();
  });

  await page.goto("http://localhost:5173/signup");

  await fillSignupForm(page, "different-password");

  await page.getByRole("button", {
    name: "회원가입",
    exact: true,
  }).click();

  await expect(page.getByRole("alert")).toHaveText(
    "비밀번호가 일치하지 않습니다."
  );

  await expect(page).toHaveURL(
    "http://localhost:5173/signup"
  );

  expect(requestCount).toBe(0);
});

test("중복된 사용자 이름 또는 이메일이면 오류를 표시한다", async ({ page }) => {
  await page.route("**/api/users", async (route) => {
    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        message: "중복된 사용자 정보",
      }),
    });
  });

  await page.goto("http://localhost:5173/signup");

  await fillSignupForm(page);

  await page.getByRole("button", {
    name: "회원가입",
    exact: true,
  }).click();

  await expect(page.getByRole("alert")).toHaveText(
    "이미 사용 중인 사용자 이름 또는 이메일입니다."
  );

  await expect(page).toHaveURL(
    "http://localhost:5173/signup"
  );

  await expect(
    page.getByRole("button", {
      name: "회원가입",
      exact: true,
    })
  ).toBeEnabled();
});

test("회원가입 요청 처리 중에는 제출 버튼을 비활성화한다", async ({ page }) => {
  let requestCount = 0;
  let releaseResponse!: () => void;

  const responseGate = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });

  await page.route("**/api/users", async (route) => {
    requestCount += 1;

    await responseGate;

    await route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        message: "중복된 사용자 정보",
      }),
    });
  });

  await page.goto("http://localhost:5173/signup");

  await fillSignupForm(page);

  try {
    await page.getByRole("button", {
      name: "회원가입",
      exact: true,
    }).click();

    const submittingButton = page.getByRole("button", {
      name: "가입 중...",
      exact: true,
    });

    await expect(submittingButton).toBeDisabled();

    await submittingButton.evaluate(
      (button: HTMLButtonElement) => button.click()
    );

    await expect.poll(() => requestCount).toBe(1);
  } finally {
    releaseResponse();
  }

  await expect(page.getByRole("alert")).toBeVisible();

  await expect(
    page.getByRole("button", {
      name: "회원가입",
      exact: true,
    })
  ).toBeEnabled();

  expect(requestCount).toBe(1);
});

test("회원가입 폼에서 로그인 페이지로 이동할 수 있다", async ({ page }) => {
  await page.goto("http://localhost:5173/signup");

  await page.locator(".auth-switch")
    .getByRole("link", { name: "로그인" })
    .click();

  await expect(page).toHaveURL(
    "http://localhost:5173/login"
  );
});

test("모바일 화면에서 회원가입 폼이 가로로 넘치지 않는다", async ({ page }) => {
  await page.setViewportSize({
    width: 390,
    height: 779,
  });

  await page.goto("http://localhost:5173/signup");

  await expect(
    page.getByRole("heading", {
      name: "회원가입",
      exact: true,
    })
  ).toBeVisible();

  await expect(
    page.getByRole("button", {
      name: "회원가입",
      exact: true,
    })
  ).toBeVisible();

  const hasHorizontalOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      window.innerWidth
  );

  expect(hasHorizontalOverflow).toBe(false);
});