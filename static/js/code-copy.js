document.addEventListener("DOMContentLoaded", () => {
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const input = document.createElement("textarea");
      input.value = text;
      input.readOnly = true;
      input.style.position = "fixed";
      input.style.top = "0";
      input.style.opacity = "0";
      document.body.appendChild(input);
      try {
        input.select();
        return document.execCommand("copy");
      } catch {
        return false;
      } finally {
        input.remove();
      }
    }
  }

  function bindCopy(button, source, label, iconOnly = false) {
    function setLabel(text) {
      if (iconOnly) {
        button.setAttribute("aria-label", text);
        button.setAttribute("data-copy-status", text === label ? "" : text);
        button.title = text;
      } else button.textContent = text;
    }
    let reset;
    setLabel(label);
    button.setAttribute("aria-live", "polite");
    button.addEventListener("click", async () => {
      if (iconOnly) {
        if (button.disabled) return;
        window.clearTimeout(reset);
        button.disabled = true;
        button.classList.remove("is-copied");
        setLabel("正在复制…");
      }
      const copied = await copyText(source.innerText);
      if (iconOnly) button.disabled = false;
      if (!copied) {
        const range = document.createRange();
        range.selectNodeContents(source);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setLabel(copied ? "已复制" : "请手动复制");
      button.classList.toggle("is-copied", copied);
      window.clearTimeout(reset);
      reset = window.setTimeout(() => {
        setLabel(label);
        button.classList.remove("is-copied");
      }, copied ? (iconOnly ? 2600 : 1800) : 5000);
    });
  }

  document.querySelectorAll("[data-join-questions]").forEach((questions) => {
    const button = document.createElement("button");
    button.className = "join-questions-copy";
    button.type = "button";
    bindCopy(button, questions, "复制全部入组题目和选项", true);
    questions.before(button);
  });

  document.querySelectorAll(".article-content pre").forEach((pre) => {
    if (pre.closest(".code-block")) return;

    const code = pre.querySelector("code");
    if (!code) return;

    const highlight = pre.closest(".highlight");
    const target = highlight || pre;

    const wrapper = document.createElement("div");
    wrapper.className = "code-block";

    target.parentNode.insertBefore(wrapper, target);

    const toolbar = document.createElement("div");
    toolbar.className = "code-block__toolbar";

    const languageClass = [...code.classList].find((className) =>
      className.startsWith("language-")
    );

    const language = languageClass
      ? languageClass.replace("language-", "").toUpperCase()
      : "TEXT";

    const label = document.createElement("span");
    label.className = "code-block__language";
    label.textContent = language;

    const button = document.createElement("button");
    button.className = "code-block__copy";
    button.type = "button";
    bindCopy(button, code, "复制");

    toolbar.append(label, button);
    wrapper.append(toolbar, target);
  });
});
