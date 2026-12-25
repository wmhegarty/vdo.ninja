// Shows the name and logo from brand/brand.js wherever a page has an element with the class "site-brand".
// A page with the class "site-brand-title" on its <html> also gets the name in its title and the logo as its icon.
(function () {
	var brand = window.siteBrand || {};
	var folder = document.currentScript.src.replace(/[^\/]*$/, "") + "brand/";
	var name = brand.name || location.hostname;
	var nameEnd = brand.name ? brand.nameEnd || "" : "";

	function showBrand() {
		[].forEach.call(document.querySelectorAll(".site-brand"), function (place) {
			var text = document.createElement("span");
			var end = document.createElement("b");
			if (brand.logo) {
				var logo = document.createElement("img");
				logo.src = folder + brand.logo;
				logo.alt = "";
				place.appendChild(logo);
			}
			text.textContent = name;
			end.textContent = nameEnd;
			text.appendChild(end);
			place.appendChild(text);
		});
		[].forEach.call(document.querySelectorAll(".site-source-code"), function (link) {
			link.href = brand.sourceCode || link.href;
		});
		if (document.documentElement.classList.contains("site-brand-title")) {
			document.title += " - " + name + nameEnd;
			if (brand.logo) {
				var icon = document.createElement("link");
				icon.rel = "icon";
				icon.href = folder + brand.logo;
				document.head.appendChild(icon);
			}
		}
	}

	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", showBrand);
	} else {
		showBrand();
	}
})();
