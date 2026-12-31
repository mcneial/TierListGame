import "@testing-library/jest-dom";

// jsdom exposes dialog elements but doesn't implement their open/close methods.
HTMLDialogElement.prototype.showModal ??= function () {
  this.open = true;
};
HTMLDialogElement.prototype.close ??= function () {
  this.open = false;
  this.dispatchEvent(new Event("close"));
};
