import { mount } from "nsh";
import { toast, ToastViewport } from "../../../../src/components/ui/toast";

mount(() => {
  toast.info("Downloading model");
  return <ToastViewport />;
});
