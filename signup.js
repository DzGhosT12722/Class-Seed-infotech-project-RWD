const signupForm = document.getElementById("signupForm");

const nameInput = document.getElementById("name");
const emailInput = document.getElementById("email");
const passwordInput = document.getElementById("password");
const confirmPasswordInput = document.getElementById("confirmPassword");
const message = document.getElementById("message");
const signupBtn = document.getElementById("signupBtn");

signupForm.addEventListener("submit", async function (event) {
    event.preventDefault();
    const name = nameInput.value.trim();
    const email = emailInput.value.trim();
    const password = passwordInput.value;
    const confirmPassword = confirmPasswordInput.value;
    // Check empty fields
    if (!name || !email || !password || !confirmPassword) {
        message.textContent = "Please fill in all fields.";
        message.style.color = "red";
        return;
    }
    // Check password length
    if (password.length < 8) {
        message.textContent =
            "Password must be at least 8 characters.";
        message.style.color = "red";
        return;
    }
    // Check passwords
    if (password !== confirmPassword) {
        message.textContent =
        "Passwords do not match.";
        message.style.color = "red";
        return;
    }
    signupBtn.disabled = true;
    signupBtn.textContent = "Creating Account...";
    try {
        const response = await fetch(
            "http://localhost:3000/api/register",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    name: name,
                    email: email,
                    password: password
                })
            }
        );
        const data = await response.json();
        if (!response.ok) {
            message.textContent =
            data.error || "Registration failed.";
            message.style.color = "red";
            signupBtn.disabled = false;
            signupBtn.textContent = "Sign Up";
            return;
        }
        // Save login information
        sessionStorage.setItem(
            "token",
            data.token
        );
        sessionStorage.setItem(
            "user",
            JSON.stringify(data.user)
        );
        message.textContent =
            "Account created successfully!";
        message.style.color = "green";
        // Redirect to shop
        setTimeout(function () {
            window.location.href = "shop.html";
        }, 1000);
    } catch (error) {
        console.error(error);
        message.textContent =
            "Cannot connect to the server.";
        message.style.color = "red";
        signupBtn.disabled = false;
        signupBtn.textContent = "Sign Up";
    }

});